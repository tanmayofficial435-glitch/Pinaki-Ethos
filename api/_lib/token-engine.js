const crypto = require("crypto");

const CLERK_API_VERSION = "2026-08-20";
let jwksCache = { uri: "", expiresAt: 0, keys: [] };

function tokenError(message, status) {
  const error = new Error(message);
  error.status = status || 400;
  return error;
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim().toLowerCase();
  if (!origin || !host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host.toLowerCase() === host &&
      (parsed.protocol === "https:" || (parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname)));
  } catch {
    return false;
  }
}

async function clerk(path, options) {
  const secret = process.env.CLERK_SECRET_KEY || "";
  if (!secret) throw tokenError("Token service is not configured. Contact Pinaki Ethos support.", 503);
  const response = await fetch("https://api.clerk.com/v1" + path, {
    method: options?.method || "GET",
    headers: {
      Authorization: "Bearer " + secret,
      "Content-Type": "application/json",
      "Clerk-API-Version": CLERK_API_VERSION
    },
    body: options?.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(10000)
  });
  const raw = await response.text();
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch {}
  if (!response.ok) {
    throw tokenError(data?.errors?.[0]?.long_message || data?.message || "Clerk request failed.", response.status);
  }
  return data;
}

async function verifySessionToken(token, req) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw tokenError("Sign in to your Pinaki Ethos account again.", 401);
  let header, claims;
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    throw tokenError("Your sign-in session is invalid. Sign in again.", 401);
  }
  if (header.alg !== "RS256" || !header.kid || !claims.sub || !/^user_[A-Za-z0-9_-]+$/.test(claims.sub)) {
    throw tokenError("Your sign-in session is invalid. Sign in again.", 401);
  }
  const now = Math.floor(Date.now() / 1000);
  if (!claims.exp || claims.exp <= now || (claims.nbf && claims.nbf > now + 30)) {
    throw tokenError("Your sign-in session expired. Sign in again.", 401);
  }
  const issuer = String(claims.iss || "").replace(/\/$/, "");
  let issuerUrl;
  try { issuerUrl = new URL(issuer); } catch { throw tokenError("Your sign-in session could not be verified.", 401); }
  if (issuerUrl.protocol !== "https:" || !issuerUrl.hostname.includes("clerk")) {
    throw tokenError("Your sign-in session could not be verified.", 401);
  }
  const jwksUrl = issuer + "/.well-known/jwks.json";
  if (jwksCache.uri !== jwksUrl || jwksCache.expiresAt < Date.now()) {
    const response = await fetch(jwksUrl, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw tokenError("Could not verify your sign-in session. Try again.", 503);
    const data = await response.json();
    jwksCache = { uri: jwksUrl, expiresAt: Date.now() + 10 * 60 * 1000, keys: data.keys || [] };
  }
  const jwk = jwksCache.keys.find(key => key.kid === header.kid);
  if (!jwk) throw tokenError("Your sign-in session key has expired. Sign in again.", 401);
  const publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
  const valid = crypto.verify(
    "RSA-SHA256",
    Buffer.from(parts[0] + "." + parts[1]),
    publicKey,
    Buffer.from(parts[2], "base64url")
  );
  if (!valid) throw tokenError("Your sign-in session could not be verified.", 401);
  if (claims.azp && req.headers.origin) {
    let allowed;
    try { allowed = new URL(req.headers.origin).origin; } catch { throw tokenError("Your sign-in session is not valid for this website.", 401); }
    if (claims.azp !== allowed) throw tokenError("Your sign-in session is not valid for this website.", 401);
  }
  return claims.sub;
}

async function authenticateRequest(req) {
  // Mutating requests require a matching Origin. Read-only GET requests may omit Origin
  // under the browser's same-origin fetch rules and are still protected by the bearer JWT.
  if (req.method !== "GET" && !sameOrigin(req)) throw tokenError("Request origin was not accepted.", 403);
  if (req.headers.origin && !sameOrigin(req)) throw tokenError("Request origin was not accepted.", 403);
  const authorization = String(req.headers.authorization || "");
  if (!authorization.startsWith("Bearer ")) throw tokenError("Sign in to Pinaki Ethos to use tokens.", 401);
  const userId = await verifySessionToken(authorization.slice(7), req);
  const user = await clerk("/users/" + encodeURIComponent(userId));
  const primaryEmail = (user.email_addresses || []).find(e => e.id === user.primary_email_address_id)?.email_address || (user.email_addresses || [])[0]?.email_address || "";
  const ownerEmail = String(process.env.PINAKI_OWNER_EMAIL || "tanmay.official435@gmail.com").trim().toLowerCase();
  const ownerUserId = String(process.env.PINAKI_OWNER_USER_ID || "").trim();
  const isOwner = (!!ownerUserId && userId === ownerUserId) || (!!primaryEmail && primaryEmail.trim().toLowerCase() === ownerEmail);
  return { userId, user, isOwner, privateMeta: Object.assign({}, user.private_metadata || {}, { __peOwnerUnlimited: isOwner }) };
}

async function reloadUser(userId) {
  const user = await clerk("/users/" + encodeURIComponent(userId));
  return { user, privateMeta: user.private_metadata || {} };
}

async function savePrivateMetadata(userId, metadata) {
  return clerk("/users/" + encodeURIComponent(userId) + "/metadata", {
    method: "PATCH",
    body: { private_metadata: metadata }
  });
}

function getBalance(metadata) {
  const balance = Number(metadata?.pinakiEthosTokenBalance || 0);
  return Number.isSafeInteger(balance) && balance > 0 ? balance : 0;
}

function getLedger(metadata) {
  return Array.isArray(metadata?.pinakiEthosTokenLedger)
    ? metadata.pinakiEthosTokenLedger.slice()
    : [];
}

function appendEntry(metadata, entry) {
  const ledger = getLedger(metadata);
  if (entry.idempotencyKey && ledger.some(item => item.idempotencyKey === entry.idempotencyKey)) {
    throw tokenError("This token operation has already been processed.", 409);
  }
  const balance = getBalance(metadata);
  const delta = Number(entry.delta);
  if (!Number.isSafeInteger(delta) || delta === 0) throw tokenError("Invalid token transaction.", 400);
  if (balance + delta < 0) {
    throw tokenError("Not enough tokens. Add tokens to your balance before using this feature.", 402);
  }
  const nextBalance = balance + delta;
  const row = {
    id: "PET-" + crypto.randomBytes(9).toString("hex").toUpperCase(),
    type: delta > 0 ? "credit" : "debit",
    amount: Math.abs(delta),
    delta,
    balanceAfter: nextBalance,
    reason: String(entry.reason || "adjustment").slice(0, 40),
    feature: entry.feature ? String(entry.feature).slice(0, 80) : null,
    referenceId: entry.referenceId ? String(entry.referenceId).slice(0, 100) : null,
    idempotencyKey: entry.idempotencyKey ? String(entry.idempotencyKey).slice(0, 140) : null,
    description: String(entry.description || "").slice(0, 180),
    createdAt: new Date().toISOString()
  };
  const nextLedger = ledger.concat(row).slice(-200);
  return {
    balance: nextBalance,
    ledger: nextLedger,
    entry: row,
    metadata: Object.assign({}, metadata, {
      pinakiEthosTokenBalance: nextBalance,
      pinakiEthosTokenLedger: nextLedger
    })
  };
}




async function d1Request(body) {
  const accountId = process.env.CF_ACCOUNT_ID || "";
  const databaseId = process.env.CF_D1_DATABASE_ID || "";
  const apiToken = process.env.CF_API_TOKEN || "";
  if (!/^[a-f0-9]{32}$/i.test(accountId) || !/^[a-f0-9-]{36}$/i.test(databaseId) || !apiToken) {
    throw tokenError("Cloudflare D1 is not configured. Add CF_ACCOUNT_ID, CF_D1_DATABASE_ID and CF_API_TOKEN in Vercel.", 503);
  }
  const response = await fetch(
    "https://api.cloudflare.com/client/v4/accounts/" + accountId + "/d1/database/" + databaseId + "/query",
    {
      method: "POST",
      headers: { Authorization: "Bearer " + apiToken, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000)
    }
  );
  const raw = await response.text();
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch {}
  if (!response.ok || data.success === false) {
    const message = data.errors?.[0]?.message || "Cloudflare D1 request failed.";
    throw tokenError(message, response.status === 401 || response.status === 403 ? 503 : response.status);
  }
  return data.result || [];
}
async function d1Query(sql, params) {
  const result = await d1Request({ sql, params: params || [] });
  return result[0] || { results: [], meta: {} };
}
async function d1Batch(batch) {
  return d1Request({ batch });
}
function rows(result) { return Array.isArray(result?.results) ? result.results : []; }
function changed(result) { return Number(result?.meta?.changes || 0); }

async function listTokenAccounts() {
  const result = await d1Query("SELECT user_id,balance,updated_at FROM pe_token_accounts ORDER BY updated_at DESC LIMIT 10000");
  return rows(result);
}
async function listTokenActivity() {
  const result = await d1Query("SELECT id,user_id,delta,balance_after,reason,feature,reference_id,description,created_at FROM pe_token_ledger ORDER BY created_at DESC LIMIT 5000");
  return rows(result);
}
async function ensureTokenAccount(userId, metadata, userCreatedAt) {
  if (!/^user_[A-Za-z0-9_-]+$/.test(String(userId || ""))) throw tokenError("Invalid user account.", 400);
  const existing = await d1Query("SELECT balance FROM pe_token_accounts WHERE user_id = ?", [userId]);
  if (rows(existing).length) return Number(rows(existing)[0].balance) || 0;

  const settings = await d1Query("SELECT setting_value FROM pe_token_settings WHERE setting_key='welcome_bonus_cutoff'");
  const cutoff = settings.results?.[0]?.setting_value || "";
  const created = Date.parse(userCreatedAt || "");
  const cutoffTime = Date.parse(cutoff);
  const initial = getBalance(metadata || {});
  const welcome = initial === 0 && Number.isFinite(created) && Number.isFinite(cutoffTime) && created >= cutoffTime;
  const balance = initial || (welcome ? 800 : 0);

  const inserted = await d1Query(
    "INSERT INTO pe_token_accounts(user_id,balance) VALUES(?,?) ON CONFLICT(user_id) DO NOTHING RETURNING balance",
    [userId, balance]
  );
  if (rows(inserted).length && balance > 0) {
    await d1Query(
      "INSERT OR IGNORE INTO pe_token_ledger(id,user_id,delta,balance_after,reason,reference_id,idempotency_key,description) VALUES(?,?,?,?,?,?,?,?)",
      ["PET-" + crypto.randomBytes(9).toString("hex").toUpperCase(), userId, balance, balance,
       welcome ? "welcome_bonus" : "initial_sync", "welcome-" + userId, "initial-account:" + userId,
       welcome ? "800 free welcome tokens for a new Pinaki Ethos account" : "Initial balance synchronized"]
    );
  }
  const current = await d1Query("SELECT balance FROM pe_token_accounts WHERE user_id=?", [userId]);
  return Number(rows(current)[0]?.balance) || 0;
}

async function featureCosts() {
  const result = await d1Query("SELECT feature,cost FROM pe_token_feature_costs ORDER BY feature");
  const costs = {};
  for (const item of rows(result)) costs[item.feature] = Number(item.cost) || 1;
  return { costs, defaultCost: 5, aliases: {} };
}
async function getFeatureCost(feature) {
  const config = await featureCosts();
  const raw = String(feature || "");
  const key = raw.startsWith("presentation-coach-") ? "presentation-coach" :
    (raw.startsWith("ai-design-generator-") ? "ai-design-generator" : raw);
  const value = Number(config.costs[key] ?? config.defaultCost);
  if (!Number.isSafeInteger(value) || value < 1) throw tokenError("This feature does not have a valid token cost configured.", 503);
  return value;
}
async function getTokenAccount(userId, metadata, userCreatedAt) {
  await ensureTokenAccount(userId, metadata, userCreatedAt);
  const [account, history, costs] = await Promise.all([
    d1Query("SELECT balance FROM pe_token_accounts WHERE user_id=?", [userId]),
    d1Query("SELECT id,delta,balance_after,reason,feature,reference_id,description,created_at FROM pe_token_ledger WHERE user_id=? ORDER BY created_at DESC LIMIT 50", [userId]),
    featureCosts()
  ]);
  return {
    balance: Number(rows(account)[0]?.balance) || 0,
    recentTransactions: rows(history).map(x => ({
      id:x.id, delta:Number(x.delta), balanceAfter:Number(x.balance_after), reason:x.reason,
      feature:x.feature, referenceId:x.reference_id, description:x.description, createdAt:x.created_at
    })),
    costs: costs.costs, defaultCost: costs.defaultCost, aliases: costs.aliases
  };
}
async function reserveTokens(userId, feature, operationId, metadata, userCreatedAt) {
  if (!/^[A-Za-z0-9_-]{12,100}$/.test(String(operationId || ""))) throw tokenError("A valid token operation ID is required. Please retry.", 400);
  await ensureTokenAccount(userId, metadata || {}, userCreatedAt);
  const existing = await d1Query("SELECT cost,status FROM pe_token_operations WHERE operation_id=? AND user_id=?", [operationId,userId]);
  if (rows(existing).length) {
    const op = rows(existing)[0];
    if (op.status === "reserved") {
      const account = await d1Query("SELECT balance FROM pe_token_accounts WHERE user_id=?", [userId]);
      return { cost:Number(op.cost), balance:Number(rows(account)[0]?.balance)||0, operationId, duplicate:true };
    }
    throw tokenError("This token operation has already been processed.", 409);
  }
  const cost = await getFeatureCost(feature);
  const now = new Date().toISOString();
  const batch = await d1Batch([
    {sql:"INSERT OR IGNORE INTO pe_token_operations(operation_id,user_id,feature,cost,status,created_at) VALUES(?,?,?,?, 'pending', ?)",params:[operationId,userId,String(feature).slice(0,80),cost,now]},
    {sql:"UPDATE pe_token_accounts SET balance=balance-?,updated_at=CURRENT_TIMESTAMP WHERE user_id=? AND balance>=? AND EXISTS(SELECT 1 FROM pe_token_operations WHERE operation_id=? AND status='pending') AND changes()>0",params:[cost,userId,cost,operationId]},
    {sql:"UPDATE pe_token_operations SET status='reserved' WHERE operation_id=? AND status='pending' AND changes()>0",params:[operationId]},
    {sql:"INSERT OR IGNORE INTO pe_token_ledger(id,user_id,delta,balance_after,reason,feature,reference_id,idempotency_key,description) SELECT ?,user_id,-cost,(SELECT balance FROM pe_token_accounts WHERE user_id=pe_token_operations.user_id),'ai_usage',feature,operation_id,?,'AI feature usage' FROM pe_token_operations WHERE operation_id=? AND status='reserved'",params:["PET-"+crypto.randomBytes(9).toString("hex").toUpperCase(),"reserve:"+operationId,operationId]},
    {sql:"DELETE FROM pe_token_operations WHERE operation_id=? AND status='pending'",params:[operationId]}
  ]);
  const operation = await d1Query("SELECT cost,status FROM pe_token_operations WHERE operation_id=? AND user_id=?", [operationId,userId]);
  if (!rows(operation).length || rows(operation)[0].status !== "reserved") {
    const account = await d1Query("SELECT balance FROM pe_token_accounts WHERE user_id=?", [userId]);
    if (Number(rows(account)[0]?.balance) < cost) throw tokenError("Not enough tokens. Add tokens to your balance before using this feature.", 402);
    throw tokenError("The token reservation could not be completed. Please retry.", 503);
  }
  const account = await d1Query("SELECT balance FROM pe_token_accounts WHERE user_id=?", [userId]);
  return { cost, balance:Number(rows(account)[0]?.balance)||0, operationId };
}
async function refundTokens(userId, feature, operationId, cost, description) {
  const op = await d1Query("SELECT cost,status FROM pe_token_operations WHERE operation_id=? AND user_id=?", [operationId,userId]);
  if (!rows(op).length || rows(op)[0].status !== "reserved") return { duplicate:true };
  const amount = Number(rows(op)[0].cost) || Number(cost) || 0;
  await d1Batch([
    {sql:"UPDATE pe_token_accounts SET balance=balance+?,updated_at=CURRENT_TIMESTAMP WHERE user_id=? AND EXISTS(SELECT 1 FROM pe_token_operations WHERE operation_id=? AND status='reserved')",params:[amount,userId,operationId]},
    {sql:"UPDATE pe_token_operations SET status='refunded',refunded_at=CURRENT_TIMESTAMP WHERE operation_id=? AND status='reserved' AND changes()>0",params:[operationId]},
    {sql:"INSERT OR IGNORE INTO pe_token_ledger(id,user_id,delta,balance_after,reason,feature,reference_id,idempotency_key,description) SELECT ?,?, ?, (SELECT balance FROM pe_token_accounts WHERE user_id=?),'ai_refund',?,?,?,? WHERE EXISTS(SELECT 1 FROM pe_token_operations WHERE operation_id=? AND status='refunded')",params:["PET-"+crypto.randomBytes(9).toString("hex").toUpperCase(),userId,amount,userId,feature,operationId,"refund:"+operationId,String(description||"AI operation failed; tokens refunded").slice(0,180),operationId]}
  ]);
  const account = await d1Query("SELECT balance FROM pe_token_accounts WHERE user_id=?", [userId]);
  return { balance:Number(rows(account)[0]?.balance)||0 };
}
async function adminAdjustTokens(userId, delta, reason, description) {
  const amount = Number(delta);
  if (!Number.isSafeInteger(amount) || !amount) throw tokenError("Invalid token adjustment.",400);
  const key = "admin:" + crypto.randomBytes(16).toString("hex");
  const current = await d1Query("SELECT balance FROM pe_token_accounts WHERE user_id=?", [userId]);
  const before = Number(rows(current)[0]?.balance)||0;
  if (before + amount < 0) throw tokenError("Token balance cannot become negative.",402);
  const updated = await d1Query("UPDATE pe_token_accounts SET balance=balance+?,updated_at=CURRENT_TIMESTAMP WHERE user_id=? RETURNING balance", [amount,userId]);
  if (!rows(updated).length) throw tokenError("Token account was not found.",404);
  const balance = Number(rows(updated)[0].balance);
  await d1Query("INSERT INTO pe_token_ledger(id,user_id,delta,balance_after,reason,idempotency_key,description) VALUES(?,?,?,?,?,?,?)",
    ["PET-"+crypto.randomBytes(9).toString("hex").toUpperCase(),userId,amount,balance,reason||"admin_adjustment",key,String(description||"").slice(0,180)]);
  return { balance, previousBalance:before };
}
async function setFeatureCost(feature, cost) {
  await d1Query("INSERT INTO pe_token_feature_costs(feature,cost,updated_at) VALUES(?,?,CURRENT_TIMESTAMP) ON CONFLICT(feature) DO UPDATE SET cost=excluded.cost,updated_at=CURRENT_TIMESTAMP", [feature,Number(cost)]);
  return { feature, cost:Number(cost) };
}
async function allocateTeamTokens(ownerId, memberId, amount, allocationId) {
  const value = Number(amount);
  const result = await d1Batch([
    {sql:"UPDATE pe_token_accounts SET balance=balance-?,updated_at=CURRENT_TIMESTAMP WHERE user_id=? AND balance>=?",params:[value,ownerId,value]},
    {sql:"UPDATE pe_token_accounts SET balance=balance+?,updated_at=CURRENT_TIMESTAMP WHERE user_id=? AND changes()>0",params:[value,memberId]},
    {sql:"INSERT INTO pe_token_ledger(id,user_id,delta,balance_after,reason,reference_id,idempotency_key,description) SELECT ?,?, -?, balance,'team_allocation',?,?, 'Tokens allocated to team member' FROM pe_token_accounts WHERE user_id=?",params:["PET-"+crypto.randomBytes(9).toString("hex").toUpperCase(),ownerId,value,allocationId,"team-out:"+allocationId,ownerId]},
    {sql:"INSERT INTO pe_token_ledger(id,user_id,delta,balance_after,reason,reference_id,idempotency_key,description) SELECT ?,?, ?, balance,'team_allocation',?,?, 'Tokens received from team owner' FROM pe_token_accounts WHERE user_id=?",params:["PET-"+crypto.randomBytes(9).toString("hex").toUpperCase(),memberId,value,allocationId,"team-in:"+allocationId,memberId]}
  ]);
  const [owner,member]=await Promise.all([
    d1Query("SELECT balance FROM pe_token_accounts WHERE user_id=?",[ownerId]),
    d1Query("SELECT balance FROM pe_token_accounts WHERE user_id=?",[memberId])
  ]);
  if (!rows(owner).length || !rows(member).length) throw tokenError("Team token allocation could not be completed.",400);
  return {ownerBalance:Number(rows(owner)[0].balance),memberBalance:Number(rows(member)[0].balance)};
}
async function creditPurchase(userId, tokens, requestId, description) {
  const amount=Number(tokens);
  const key="purchase:"+String(requestId);
  const prior=await d1Query("SELECT id FROM pe_token_ledger WHERE user_id=? AND idempotency_key=?",[userId,key]);
  if(rows(prior).length) {
    const a=await d1Query("SELECT balance FROM pe_token_accounts WHERE user_id=?",[userId]);
    return {balance:Number(rows(a)[0]?.balance)||0,duplicate:true};
  }
  const updated=await d1Query("UPDATE pe_token_accounts SET balance=balance+?,updated_at=CURRENT_TIMESTAMP WHERE user_id=? RETURNING balance",[amount,userId]);
  if(!rows(updated).length) throw tokenError("Token account was not found.",404);
  const balance=Number(rows(updated)[0].balance);
  await d1Query("INSERT INTO pe_token_ledger(id,user_id,delta,balance_after,reason,reference_id,idempotency_key,description) VALUES(?,?,?,?,?,?,?,?)",
    ["PET-"+crypto.randomBytes(9).toString("hex").toUpperCase(),userId,amount,balance,"purchase",requestId,key,String(description||"Verified token purchase").slice(0,180)]);
  return {balance,duplicate:false};
}
async function linkTeamMember(ownerId, memberId) {
  await d1Query("INSERT OR IGNORE INTO pe_token_team_members(owner_id,member_id) VALUES(?,?)",[ownerId,memberId]);
  return {linked:true};
}
async function supabaseRpc(name,args) {
  const a=args||{};
  if(name==="pe_get_token_account") {
    const result=await getTokenAccount(a.p_user_id,{},null);
    return {balance:result.balance,recentTransactions:result.recentTransactions};
  }
  if(name==="pe_credit_purchase") return creditPurchase(a.p_user_id,a.p_tokens,a.p_request_id,a.p_description);
  if(name==="pe_admin_link_team_member") return linkTeamMember(a.p_owner_id,a.p_member_id);
  throw tokenError("Unsupported token database operation: "+name,500);
}

async function listTokenAccountsCompat() { return listTokenAccounts(); }
module.exports = {
  tokenError, clerk, sameOrigin, authenticateRequest, verifySessionToken,
  reloadUser, savePrivateMetadata, getBalance, getLedger, appendEntry,
  getFeatureCost, reserveTokens, refundTokens, featureCosts, supabaseRpc,
  ensureTokenAccount, getTokenAccount, adminAdjustTokens, setFeatureCost,
  allocateTeamTokens, listTokenAccounts, listTokenActivity, d1Query, d1Batch,
  creditPurchase
};
