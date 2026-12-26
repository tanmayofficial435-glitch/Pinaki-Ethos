const engine = require("./_lib/token-engine");

module.exports = async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }
  try {
    const account = await engine.authenticateRequest(req);
    const data = await engine.getTokenAccount(account.userId, account.privateMeta, account.user?.created_at);
    return res.status(200).json({ ok: true, currency: "tokens", ...data });
  } catch (error) {
    const status = Number(error.status) || 500;
    return res.status(status >= 400 && status < 600 ? status : 500).json({
      ok: false,
      error: status === 500 ? "Could not load your token account. Please try again." : error.message
    });
  }
};
