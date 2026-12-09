const crypto = require("crypto");
const tokenEngine = require("./_lib/token-engine");

const PACKS = Object.freeze({
  "100": { tokens: 100, amountRupees: 49, amountMinor: 4900 },
  "500": { tokens: 500, amountRupees: 199, amountMinor: 19900 },
  "1000": { tokens: 1000, amountRupees: 349, amountMinor: 34900 },
  "5000": { tokens: 5000, amountRupees: 1499, amountMinor: 149900 }
});

function reply(res, status, payload) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  return res.status(status).json(payload);
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return reply(res, 405, { ok: false, error: "Method not allowed." });
  }

  try {
    const account = await tokenEngine.authenticateRequest(req);
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const pack = PACKS[String(body.tokens || "")];
    const operationId = String(body.operationId || "");
    if (!pack) return reply(res, 400, { ok: false, error: "Choose a valid token pack." });
    if (!/^[A-Za-z0-9_-]{12,40}$/.test(operationId)) {
      return reply(res, 400, { ok: false, error: "A valid checkout operation ID is required." });
    }

    const base = String(process.env.PINAKI_PAYMENTS_API_URL || "").trim();
    const apiKey = String(process.env.PINAKI_PAYMENTS_API_KEY || "").trim();
    let endpoint;
    try {
      endpoint = new URL(base);
      if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error("invalid");
    } catch {
      return reply(res, 503, { ok: false, error: "Pinaki Payments test integration is not configured." });
    }
    // This Ethos bridge intentionally accepts test keys only. It cannot initiate
    // real-money payment collection or activate paid entitlements.
    if (!apiKey.startsWith("pp_test_")) {
      return reply(res, 503, { ok: false, error: "Only an approved Pinaki Payments test key can be used by this preview integration." });
    }

    endpoint.pathname = "/api/v1/payments";
    const operationDigest = crypto.createHash("sha256").update(account.userId + ":" + operationId, "utf8").digest("hex");
    const idempotencyKey = "ethos-" + operationDigest;
    const externalReference = "ethos_" + operationDigest;
    const upstream = await fetch(endpoint.toString(), {
      method: "POST",
      headers: {
        Authorization: "Bearer " + apiKey,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey
      },
      body: JSON.stringify({
        amountMinor: pack.amountMinor,
        currency: "INR",
        externalReference
      }),
      signal: AbortSignal.timeout(10000),
      redirect: "error",
      cache: "no-store"
    });
    const raw = await upstream.text();
    let data = {};
    try { data = raw ? JSON.parse(raw) : {}; } catch {}
    if (!upstream.ok) {
      const status = upstream.status === 409 ? 409 : upstream.status === 401 || upstream.status === 403 ? 503 : 502;
      return reply(res, status, { ok: false, error: status === 409 ? "This checkout operation was reused with different details." : "Pinaki Payments could not create a test payment intent." });
    }
    const payment = data.payment || data.intent || null;
    if (!payment || typeof payment.id !== "string" || !/^pay_test_[A-Za-z0-9_-]{8,100}$/.test(payment.id) || payment.status !== "created" || data.testMode !== true || Number(payment.amount_minor) !== pack.amountMinor || payment.currency !== "INR" || (payment.external_reference || "") !== externalReference) {
      return reply(res, 502, { ok: false, error: "Pinaki Payments returned an unexpected test-intent response." });
    }

    return reply(res, 201, {
      ok: true,
      testMode: true,
      previewOnly: true,
      payment: {
        id: payment.id,
        status: payment.status,
        amountMinor: pack.amountMinor,
        currency: "INR",
        tokens: pack.tokens,
        amountRupees: pack.amountRupees
      },
      message: "Preview intent created. No money was collected and no tokens were credited."
    });
  } catch (error) {
    const status = Number(error.status) || 500;
    return reply(res, status >= 400 && status < 600 ? status : 500, {
      ok: false,
      error: status === 500 ? "Could not create a preview payment intent." : String(error.message || "Request failed.").slice(0, 200)
    });
  }
};
