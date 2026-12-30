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
  let user;
  try {
    user = await clerk("/users/" + encodeURIComponent(userId));
  } catch (error) {
    // A development-instance session can be cryptographically valid but its user ID
    // will not exist in the production instance. Return an auth error, not a misleading
    // API 404, and never create or silently map a different account.
    if (Number(error.status) === 404) {
      throw tokenError("This account belongs to a different Clerk environment. Please create or sign in to your production Pinaki Ethos account.", 401);
    }
    throw error;
  }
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



async function supabaseRpc(name, args) {
  const url = process.env.SUPABASE_URL || "";
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!/^https:\/\//.test(url) || !key) throw tokenError("The secure token database is not configured. Contact Pinaki Ethos support.", 503);
  const response = await fetch(url.replace(/\/$/, "") + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(args || {}),
    signal: AbortSignal.timeout(12000)
  });
  const raw = await response.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch {}
  if (!response.ok) {
    const message = data?.message || data?.hint || "Secure token database request failed.";
    throw tokenError(message, response.status === 404 || response.status === 400 ? 503 : response.status);
  }
  return data;
}


async function supabaseRows(table, query) {
  const url = process.env.SUPABASE_URL || "";
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!/^https:\/\//.test(url) || !key) throw tokenError("The secure token database is not configured.",503);
  const response = await fetch(url.replace(/\/$/,"") + "/rest/v1/" + table + "?" + query, {
    headers: { apikey:key, Authorization:"Bearer "+key, Accept:"application/json" },
    signal: AbortSignal.timeout(12000)
  });
  const raw=await response.text(); let data=[];
  try{data=raw?JSON.parse(raw):[];}catch{}
  if(!response.ok) throw tokenError(data?.message||"Could not read token records.",response.status);
  return Array.isArray(data)?data:[];
}
async function listTokenAccounts() {
  return supabaseRows("pe_token_accounts","select=user_id,balance,updated_at&order=updated_at.desc&limit=10000");
}
async function listTokenActivity() {
  return supabaseRows("pe_token_ledger","select=id,user_id,delta,balance_after,reason,feature,reference_id,description,created_at&order=created_at.desc&limit=5000");
}
async function ensureTokenAccount(userId, metadata) {
  const result = await supabaseRpc("pe_ensure_token_account", {
    p_user_id: userId,
    p_initial_balance: getBalance(metadata || {})
  });
  return Number(result?.balance) || 0;
}

async function getTokenAccount(userId, metadata) {
  await ensureTokenAccount(userId, metadata);
  const [account, costs] = await Promise.all([
    supabaseRpc("pe_get_token_account", { p_user_id: userId }),
    featureCosts()
  ]);
  return {
    balance: Number(account?.balance) || 0,
    recentTransactions: Array.isArray(account?.recentTransactions) ? account.recentTransactions : [],
    costs: costs.costs || {},
    defaultCost: costs.defaultCost || 1,
    aliases: costs.aliases || {}
  };
}

async function reserveTokens(userId, feature, operationId, metadata) {
  if (!/^[A-Za-z0-9_-]{12,100}$/.test(String(operationId || ""))) {
    throw tokenError("A valid token operation ID is required. Please retry.", 400);
  }
  await ensureTokenAccount(userId, metadata || {});
  const result = await supabaseRpc("pe_reserve_tokens", {
    p_user_id: userId, p_feature: feature, p_operation_id: operationId
  });
  return { cost: Number(result?.cost), balance: Number(result?.balance), operationId };
}

async function refundTokens(userId, feature, operationId, cost, description) {
  return supabaseRpc("pe_refund_tokens", {
    p_user_id: userId, p_feature: feature, p_operation_id: operationId,
    p_cost: Number(cost), p_description: description || null
  });
}

async function featureCosts() {
  return supabaseRpc("pe_get_token_costs", {});
}

async function getFeatureCost(feature) {
  const config = await featureCosts();
  const aliases = config.aliases || {};
  const key = aliases[feature] || (String(feature).startsWith("presentation-coach-") ? "presentation-coach" :
    (String(feature).startsWith("ai-design-generator-") ? "ai-design-generator" : feature));
  const value = Number((config.costs || {})[key] ?? config.defaultCost ?? 1);
  if (!Number.isSafeInteger(value) || value < 1) throw tokenError("This feature does not have a valid token cost configured.",503);
  return value;
}

async function adminAdjustTokens(userId, delta, reason, description) {
  return supabaseRpc("pe_admin_adjust_tokens", {
    p_user_id: userId, p_delta: Number(delta),
    p_reason: String(reason || "admin_adjustment"),
    p_description: String(description || "")
  });
}

async function setFeatureCost(feature, cost) {
  return supabaseRpc("pe_set_token_cost", { p_feature: feature, p_cost: Number(cost) });
}

async function allocateTeamTokens(ownerId, memberId, amount, allocationId) {
  return supabaseRpc("pe_allocate_team_tokens", {
    p_owner_id: ownerId, p_member_id: memberId,
    p_amount: Number(amount), p_allocation_id: allocationId
  });
}


module.exports = {
  tokenError,
  clerk,
  sameOrigin,
  authenticateRequest,
  verifySessionToken,
  reloadUser,
  savePrivateMetadata,
  getBalance,
  getLedger,
  appendEntry,
  getFeatureCost,
  reserveTokens,
  refundTokens,
  featureCosts,
  supabaseRpc,
  ensureTokenAccount,
  getTokenAccount,
  adminAdjustTokens,
  setFeatureCost,
  allocateTeamTokens,
  listTokenAccounts,
  listTokenActivity
};
