module.exports = async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  const publishableKey = String(process.env.CLERK_PUBLISHABLE_KEY || "").trim();
  if (!/^pk_(live|test)_[A-Za-z0-9_-]+$/.test(publishableKey)) {
    return res.status(503).json({
      ok: false,
      error: "Secure sign-in is not configured for this deployment."
    });
  }

  return res.status(200).json({ ok: true, publishableKey });
};