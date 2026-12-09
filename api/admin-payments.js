const crypto = require("crypto");
const tokenEngine = require("./_lib/token-engine");

const COOKIE_NAME = "pe_admin_session";
const LEGACY_COOKIE_NAME = "__Host-pe_admin_session";
const SESSION_TTL_SECONDS = 8 * 60 * 60;
const CLERK_API_VERSION = "2026-08-20";
const PACKS = { 100:49, 500:199, 1000:349, 5000:1499 };

function sendHeaders(res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
}
function cookie(req, name) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i >= 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}
function validAdmin(req) {
  const secret = process.env.ADMIN_SESSION_SECRET || "";
  if ((process.env.ADMIN_PASSWORD || "").length < 12 || secret.length < 64) return false;
  const parts = (cookie(req, COOKIE_NAME) || cookie(req, LEGACY_COOKIE_NAME)).split(".");
  if (parts.length !== 2 || !/^\d{13}$/.test(parts[0])) return false;
  const expected = Buffer.from(crypto.createHmac("sha256", secret).update(parts[0]).digest("base64url"));
  const actual = Buffer.from(parts[1]);
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return false;
  const age = Date.now() - Number(parts[0]);
  return age >= -60000 && age <= SESSION_TTL_SECONDS * 1000;
}
function sameOrigin(req) {
  const origin = req.headers.origin;
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim().toLowerCase();
  if (!origin || !host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host.toLowerCase() === host && (parsed.protocol === "https:" || (parsed.protocol === "http:" && ["localhost","127.0.0.1"].includes(parsed.hostname)));
  } catch { return false; }
}
function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") { try { return JSON.parse(req.body) || {}; } catch {} }
  return {};
}
async function clerk(path, options) {
  const response = await fetch("https://api.clerk.com/v1" + path, {
    method: options?.method || "GET",
    headers: { Authorization: "Bearer " + (process.env.CLERK_SECRET_KEY || ""), "Content-Type": "application/json", "Clerk-API-Version": CLERK_API_VERSION },
    body: options?.body ? JSON.stringify(options.body) : undefined
  });
  const raw = await response.text();
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch {}
  if (!response.ok) {
    const error = new Error(data?.errors?.[0]?.long_message || data?.message || "Clerk request failed.");
    error.status = response.status;
    throw error;
  }
  return data;
}
async function allUsers() {
  const all = [];
  for (let offset = 0; offset < 2000; offset += 100) {
    const page = await clerk("/users?limit=100&offset=" + offset + "&order_by=-created_at");
    if (!Array.isArray(page) || !page.length) break;
    all.push(...page);
    if (page.length < 100) break;
  }
  return all;
}
function emailOf(user) {
  const list = Array.isArray(user.email_addresses) ? user.email_addresses : [];
  return list.find(x => x.id === user.primary_email_address_id)?.email_address || list[0]?.email_address || "";
}
function safeRequest(item, user) {
  return {
    id: item.id, userId: user.id, name: [user.first_name,user.last_name].filter(Boolean).join(" ") || user.username || "Pinaki Ethos member",
    email: emailOf(user), tokens: Number(item.tokens) || 0, amount: Number(item.amount) || 0,
    reference: String(item.reference || ""), status: String(item.status || "pending"),
    createdAt: item.createdAt || null, verifiedAt: item.verifiedAt || null
  };
}
async function claimTerminalStatus(requestId, userId, status) {
  const result = await tokenEngine.supabaseRpc("pe_set_payment_reference_status", {
    p_request_id: requestId, p_user_id: userId, p_status: status
  });
  if (result?.conflict) {
    const error = new Error("This payment request was already processed with a different decision.");
    error.status = 409;
    throw error;
  }
  if (result?.notFound || !(result?.updated || result?.alreadyProcessed)) {
    const error = new Error("The payment-reference registry could not confirm this request. No approval or token credit was completed.");
    error.status = 503;
    throw error;
  }
  return result;
}
module.exports = async function handler(req, res) {
  sendHeaders(res);
  if (!["GET","POST"].includes(req.method)) { res.setHeader("Allow","GET, POST"); return res.status(405).json({ok:false,error:"Method not allowed."}); }
  if (!validAdmin(req)) return res.status(401).json({ok:false,error:"Management session expired. Sign in again."});
  if (req.method === "POST" && !sameOrigin(req)) return res.status(403).json({ok:false,error:"Request origin was not accepted."});
  if (!process.env.CLERK_SECRET_KEY) return res.status(503).json({ok:false,error:"Payment management needs CLERK_SECRET_KEY in Vercel Production."});
  try {
    if (req.method === "GET") {
      const users = await allUsers();
      const requests = [];
      let pending = 0, approved = 0, rejected = 0;
      for (const user of users) {
        const list = user.private_metadata?.pinakiEthosPayments;
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          const row = safeRequest(item,user);
          requests.push(row);
          if (row.status === "pending") pending++;
          else if (row.status === "approved") approved++;
          else if (row.status === "rejected") rejected++;
        }
      }
      requests.sort((a,b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      return res.status(200).json({ok:true,requests:requests.slice(0,300),stats:{pending,approved,rejected,users:users.length}});
    }
    const body = readBody(req);
    const userId = String(body.userId || "");
    const requestId = String(body.requestId || "");
    const action = String(body.action || "");
    if (!/^user_[A-Za-z0-9_-]+$/.test(userId) || !/^PE-[A-F0-9]{14}$/.test(requestId) || !["approve","reject"].includes(action)) {
      return res.status(400).json({ok:false,error:"Choose a valid payment request and action."});
    }
    const user = await clerk("/users/" + encodeURIComponent(userId));
    const privateMeta = user.private_metadata || {};
    const list = Array.isArray(privateMeta.pinakiEthosPayments) ? privateMeta.pinakiEthosPayments.slice() : [];
    const index = list.findIndex(item => item.id === requestId);
    if (index < 0) return res.status(404).json({ok:false,error:"Payment request not found."});
    const item = list[index];
    const targetStatus = action === "approve" ? "approved" : "rejected";
    const tokens = Number(item.tokens);
    const amount = Number(item.amount);
    if (!PACKS[tokens] || PACKS[tokens] !== amount) return res.status(400).json({ok:false,error:"The stored order amount does not match an available token pack."});

    if (item.status !== "pending" && item.status !== targetStatus) {
      return res.status(409).json({ok:false,error:"This payment request has already been processed with a different decision."});
    }

    if (action === "approve") {
      const reference = String(item.reference || "").replace(/\\s+/g, "").toUpperCase();
      const users = await allUsers();
      const duplicate = users.some(person => {
        const other = person.private_metadata?.pinakiEthosPayments;
        return Array.isArray(other) && other.some(payment =>
          payment.id !== requestId &&
          String(payment.reference || "").replace(/\\s+/g, "").toUpperCase() === reference &&
          payment.status === "approved"
        );
      });
      if (duplicate) return res.status(409).json({ok:false,error:"This transaction reference has already been approved for another order."});

      // Claim the terminal state only after legacy duplicate checks pass.
      // This conditional database transition serializes approve vs reject.
      await claimTerminalStatus(requestId, userId, targetStatus);

      // The purchase RPC must itself be idempotent by request ID. If the
      // following Clerk write fails, retrying this action reuses that ID.
      await tokenEngine.ensureTokenAccount(userId,privateMeta);
      const credit = await tokenEngine.supabaseRpc("pe_credit_purchase", {
        p_user_id:userId,p_tokens:tokens,p_request_id:requestId,
        p_description:"Verified UPI token pack · "+amount+" INR"
      });
      const balance = Number(credit?.balance);
      if (!Number.isSafeInteger(balance) || balance < 0) return res.status(503).json({ok:false,error:"Token credit could not be confirmed. Retry the same approval to reconcile; do not create another payment request."});
      if (item.status === "pending") {
        list[index] = Object.assign({},item,{status:"approved",verifiedAt:new Date().toISOString(),verifiedBy:"management_console"});
        const legacyLedger = Array.isArray(privateMeta.pinakiEthosTokenLedger) ? privateMeta.pinakiEthosTokenLedger.slice(-49) : [];
        if (!legacyLedger.some(row=>row.orderId===requestId)) legacyLedger.push({orderId:requestId,tokens,amount,reference:String(item.reference || ""),creditedAt:new Date().toISOString()});
        await clerk("/users/" + encodeURIComponent(userId) + "/metadata",{method:"PATCH",body:{private_metadata:Object.assign({},privateMeta,{pinakiEthosPayments:list,pinakiEthosTokenBalance:balance,pinakiEthosTokenLedger:legacyLedger})}});
      }
      return res.status(200).json({ok:true,message:item.status === "approved" ? "Approval already recorded. Registry and token credit were reconciled." : tokens.toLocaleString("en-IN")+" tokens credited to "+(emailOf(user)||"the member")+".",balance,duplicateCredit:Boolean(credit.duplicate),referenceRegistrySynced:true,alreadyProcessed:item.status === targetStatus});
    }

    await claimTerminalStatus(requestId, userId, targetStatus);
    if (item.status === "pending") {
      list[index] = Object.assign({},item,{status:"rejected",rejectedAt:new Date().toISOString(),rejectedBy:"management_console"});
      await clerk("/users/" + encodeURIComponent(userId) + "/metadata",{method:"PATCH",body:{private_metadata:Object.assign({},privateMeta,{pinakiEthosPayments:list})}});
    }
    return res.status(200).json({ok:true,message:item.status === "rejected" ? "Rejection already recorded. Registry was reconciled; no tokens were credited." : "Payment request rejected. No tokens were credited.",referenceRegistrySynced:true,alreadyProcessed:item.status === targetStatus});
  } catch (error) {
    const status = Number(error.status) || 500;
    return res.status(status >= 400 && status < 600 ? status : 500).json({ok:false,error:status === 500 ? "The payment management service could not complete the request. Retry the same decision after checking service status." : String(error.message || "Request failed.").slice(0,240)});
  }
};
