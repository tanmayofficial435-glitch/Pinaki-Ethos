const crypto = require("crypto");
const tokenEngine = require("./_lib/token-engine");
const { normalizePaymentReference, isValidPaymentReference, hashPaymentReference } = require("./_lib/payment-reference");

const CLERK_API_VERSION = "2026-08-20";
const PACKS = {
  "100": { tokens: 100, amount: 49 },
  "500": { tokens: 500, amount: 199 },
  "1000": { tokens: 1000, amount: 349 },
  "5000": { tokens: 5000, amount: 1499 }
};
let jwksCache = { uri: "", expiresAt: 0, keys: [] };

function sendHeaders(res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
}
function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") { try { return JSON.parse(req.body) || {}; } catch {} }
  return {};
}
function sameOrigin(req) {
  const origin = req.headers.origin;
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim().toLowerCase();
  if (!origin || !host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host.toLowerCase() === host &&
      (parsed.protocol === "https:" || (parsed.protocol === "http:" && ["localhost","127.0.0.1"].includes(parsed.hostname)));
  } catch { return false; }
}
async function clerk(path, options) {
  const response = await fetch("https://api.clerk.com/v1" + path, {
    method: options?.method || "GET",
    headers: {
      Authorization: "Bearer " + (process.env.CLERK_SECRET_KEY || ""),
      "Content-Type": "application/json",
      "Clerk-API-Version": CLERK_API_VERSION
    },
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
async function verifySessionToken(token, req) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("Sign in to your Pinaki Ethos account again.");
  let header, claims;
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch { throw new Error("Your sign-in session is invalid. Sign in again."); }
  if (header.alg !== "RS256" || !header.kid || !claims.sub || !/^user_[A-Za-z0-9_-]+$/.test(claims.sub)) {
    throw new Error("Your sign-in session is invalid. Sign in again.");
  }
  const now = Math.floor(Date.now() / 1000);
  if (!claims.exp || claims.exp <= now || (claims.nbf && claims.nbf > now + 30)) {
    throw new Error("Your sign-in session expired. Sign in again.");
  }
  const issuer = String(claims.iss || "").replace(/\/$/, "");
  let issuerUrl;
  try { issuerUrl = new URL(issuer); } catch { throw new Error("Your sign-in session could not be verified."); }
  if (issuerUrl.protocol !== "https:" || !issuerUrl.hostname.includes("clerk")) {
    throw new Error("Your sign-in session could not be verified.");
  }
  const jwksUrl = issuer + "/.well-known/jwks.json";
  if (jwksCache.uri !== jwksUrl || jwksCache.expiresAt < Date.now()) {
    const response = await fetch(jwksUrl, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error("Could not verify your sign-in session. Try again.");
    const data = await response.json();
    jwksCache = { uri: jwksUrl, expiresAt: Date.now() + 10 * 60 * 1000, keys: data.keys || [] };
  }
  const jwk = jwksCache.keys.find(key => key.kid === header.kid);
  if (!jwk) throw new Error("Your sign-in session key has expired. Sign in again.");
  const publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
  const valid = crypto.verify("RSA-SHA256", Buffer.from(parts[0] + "." + parts[1]), publicKey, Buffer.from(parts[2], "base64url"));
  if (!valid) throw new Error("Your sign-in session could not be verified.");
  if (claims.azp && req.headers.origin) {
    const allowed = new URL(req.headers.origin).origin;
    if (claims.azp !== allowed) throw new Error("Your sign-in session is not valid for this website.");
  }
  return claims.sub;
}
function emailOf(user) {
  const list = Array.isArray(user.email_addresses) ? user.email_addresses : [];
  return list.find(x => x.id === user.primary_email_address_id)?.email_address || list[0]?.email_address || "";
}
async function listUsers() {
  const all = [];
  for (let offset = 0; offset < 2000; offset += 100) {
    const page = await clerk("/users?limit=100&offset=" + offset + "&order_by=-created_at");
    if (!Array.isArray(page) || !page.length) break;
    all.push(...page);
    if (page.length < 100) break;
  }
  return all;
}
module.exports = async function handler(req, res) {
  sendHeaders(res);
  if (!["GET","POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }
  if (req.method !== "GET" && !sameOrigin(req)) return res.status(403).json({ ok: false, error: "Request origin was not accepted." });
  if (req.headers.origin && !sameOrigin(req)) return res.status(403).json({ ok: false, error: "Request origin was not accepted." });
  if (!process.env.CLERK_SECRET_KEY) return res.status(503).json({ ok: false, error: "Payment requests are not configured. Contact Pinaki Ethos support." });
  try {
    const authorization = String(req.headers.authorization || "");
    if (!authorization.startsWith("Bearer ")) return res.status(401).json({ ok: false, error: "Sign in to submit or view a payment request." });
    const userId = await verifySessionToken(authorization.slice(7), req);
    const user = await clerk("/users/" + encodeURIComponent(userId));
    const privateMeta = user.private_metadata || {};
    const requests = Array.isArray(privateMeta.pinakiEthosPayments) ? privateMeta.pinakiEthosPayments : [];
    const account = await tokenEngine.getTokenAccount(userId, privateMeta);
    const balance = account.balance;

    if (req.method === "GET") {
      return res.status(200).json({ ok: true, balance, requests: requests.slice().reverse().slice(0, 20) });
    }

    const body = readBody(req);
    const pack = PACKS[String(body.tokens || "")];
    const reference = normalizePaymentReference(body.reference);
    if (!pack) return res.status(400).json({ ok: false, error: "Choose one of the available token packs." });
    if (!isValidPaymentReference(reference)) return res.status(400).json({ ok: false, error: "Enter a valid UPI transaction reference (6–40 letters or numbers)." });
    if (requests.filter(item => item.status === "pending").length >= 5) {
      return res.status(429).json({ ok: false, error: "You already have several pending payment requests. Wait for review before submitting another." });
    }
    const allUsers = await listUsers();
    const normalized = reference.toUpperCase();
    const duplicate = allUsers.some(person => {
      const list = person.private_metadata?.pinakiEthosPayments;
      return Array.isArray(list) && list.some(item => normalizePaymentReference(item.reference) === normalized);
    });
    if (duplicate) return res.status(409).json({ ok: false, error: "That transaction reference has already been submitted. Check it and contact support if you believe this is an error." });

    const request = {
      id: "PE-" + crypto.randomBytes(7).toString("hex").toUpperCase(),
      tokens: pack.tokens,
      amount: pack.amount,
      reference,
      status: "pending",
      createdAt: new Date().toISOString()
    };
    // The database uniqueness constraint closes the race left by the legacy
    // cross-account Clerk metadata scan. Only a SHA-256 digest is stored.
    let claim;
    try {
      claim = await tokenEngine.supabaseRpc("pe_claim_payment_reference", {
        p_reference_hash: hashPaymentReference(reference),
        p_user_id: userId,
        p_request_id: request.id
      });
    } catch {
      const unavailable = new Error("Secure payment-reference protection is not ready. Please try again later.");
      unavailable.status = 503;
      throw unavailable;
    }
    if (!claim?.claimed) return res.status(409).json({ ok: false, error: "That transaction reference has already been submitted. Check it and contact support if you believe this is an error." });

    const next = requests.concat(request).slice(-30);
    await clerk("/users/" + encodeURIComponent(userId) + "/metadata", {
      method: "PATCH",
      body: { private_metadata: Object.assign({}, privateMeta, { pinakiEthosPayments: next }) }
    });
    return res.status(201).json({ ok: true, request, message: "Payment request submitted. Tokens remain pending until an administrator verifies the payment." });
  } catch (error) {
    const status = Number(error.status) || 400;
    return res.status(status >= 400 && status < 600 ? status : 400).json({ ok: false, error: String(error.message || "Could not process the payment request.").slice(0, 240) });
  }
};