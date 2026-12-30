const FRONTEND_API = process.env.CLERK_FRONTEND_API_URL || "https://frontend-api.clerk.services";
const PROXY_URL = "https://pinaki-ethos.vercel.app/__clerk";
const HOP_BY_HOP = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailers", "transfer-encoding", "upgrade", "host",
  "content-length", "accept-encoding"
]);
const ALLOWED_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

module.exports = async function clerkProxy(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (!ALLOWED_METHODS.has(req.method)) {
    res.setHeader("Allow", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
    return res.status(405).json({ error: "Method not allowed." });
  }

  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!secretKey) {
    console.error("Clerk proxy is missing CLERK_SECRET_KEY.");
    return res.status(503).json({ error: "Authentication service is not configured." });
  }

  let path = req.query && req.query.path;
  if (Array.isArray(path)) path = path.join("/");
  path = String(path || "").replace(/^\/+/, "");
  if (!path || path.length > 2048 || path.includes("..") || path.includes("\\")) {
    return res.status(400).json({ error: "Invalid Clerk proxy path." });
  }

  const incoming = new URL(req.url, "https://pinaki-ethos.vercel.app");
  incoming.searchParams.delete("path");
  const upstreamUrl = FRONTEND_API.replace(/\/$/, "") + "/" + path + incoming.search;

  const headers = new Headers();
  for (const [name, rawValue] of Object.entries(req.headers || {})) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || lower.startsWith("x-vercel-")) continue;
    if (rawValue === undefined) continue;
    headers.set(name, Array.isArray(rawValue) ? rawValue.join(", ") : String(rawValue));
  }

  const forwardedFor = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  if (forwardedFor) headers.set("X-Forwarded-For", forwardedFor);
  headers.set("Clerk-Proxy-Url", PROXY_URL);
  headers.set("Clerk-Secret-Key", secretKey);

  try {
    let body;
    if (!["GET", "HEAD"].includes(req.method)) {
      const chunks = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      body = Buffer.concat(chunks);
    }

    const upstream = await fetch(upstreamUrl, {
      method: req.method,
      headers,
      body,
      redirect: "manual"
    });

    for (const [name, value] of upstream.headers) {
      const lower = name.toLowerCase();
      if (HOP_BY_HOP.has(lower) || lower === "set-cookie" || lower === "content-encoding") continue;
      if (lower === "location") {
        let rewritten = value;
        try {
          const target = new URL(value, FRONTEND_API);
          if (target.origin === new URL(FRONTEND_API).origin) {
            rewritten = PROXY_URL + target.pathname + target.search + target.hash;
          }
        } catch {}
        res.setHeader(name, rewritten);
      } else {
        res.setHeader(name, value);
      }
    }

    const cookies = typeof upstream.headers.getSetCookie === "function"
      ? upstream.headers.getSetCookie()
      : (upstream.headers.get("set-cookie") ? [upstream.headers.get("set-cookie")] : []);
    if (cookies.length) res.setHeader("Set-Cookie", cookies);

    res.statusCode = upstream.status;
    if (req.method === "HEAD" || upstream.status === 204 || upstream.status === 304) {
      return res.end();
    }
    const payload = Buffer.from(await upstream.arrayBuffer());
    return res.end(payload);
  } catch (error) {
    console.error("Clerk Frontend API proxy failed:", error);
    return res.status(502).json({ error: "Authentication service could not be reached." });
  }
};

module.exports.config = { api: { bodyParser: false } };
