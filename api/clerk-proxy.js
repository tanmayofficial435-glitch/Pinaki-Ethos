const UPSTREAM_ORIGIN = "https://frontend-api.clerk.services";
const PROXY_URL = "https://pinaki-ethos.vercel.app/__clerk";

function getClientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) return forwarded.trim();
  const realIp = req.headers["x-real-ip"];
  if (typeof realIp === "string" && realIp.trim()) return realIp.trim();
  return "";
}

function buildUpstreamUrl(req) {
  const incoming = new URL(req.url || "/", "https://pinaki-ethos.vercel.app");
  const path = incoming.searchParams.get("__clerk_path") || "";
  incoming.searchParams.delete("__clerk_path");
  const safePath = path.replace(/^\\/+/, "");
  if (safePath.split("/").some(part => part === "." || part === "..")) {
    throw new Error("Invalid Clerk proxy path.");
  }
  const target = new URL(safePath, UPSTREAM_ORIGIN + "/");
  target.search = incoming.search;
  return target;
}

module.exports = async function clerkProxy(req, res) {
  const allowed = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
  if (!allowed.has(req.method)) {
    res.setHeader("Allow", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
    return res.status(405).send("Method not allowed.");
  }

  const secret = String(process.env.CLERK_SECRET_KEY || "").trim();
  if (!secret) {
    return res.status(503).json({ error: "Clerk proxy is not configured." });
  }

  const clientIp = getClientIp(req);
  if (!clientIp) {
    return res.status(400).json({ error: "Client IP could not be determined for secure Clerk proxying." });
  }

  let target;
  try {
    target = buildUpstreamUrl(req);
  } catch {
    return res.status(400).json({ error: "Invalid Clerk proxy request." });
  }

  const headers = new Headers();
  const blocked = new Set([
    "host", "connection", "content-length", "transfer-encoding",
    "keep-alive", "proxy-authenticate", "proxy-authorization",
    "te", "trailer", "upgrade", "accept-encoding"
  ]);

  for (const [name, value] of Object.entries(req.headers || {})) {
    if (blocked.has(name.toLowerCase()) || value == null) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else {
      headers.set(name, String(value));
    }
  }

  headers.set("Clerk-Proxy-Url", PROXY_URL);
  headers.set("Clerk-Secret-Key", secret);
  headers.set("X-Forwarded-For", clientIp);

  let body;
  if (!["GET", "HEAD"].includes(req.method)) {
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    if (chunks.length) body = Buffer.concat(chunks);
  }

  try {
    const upstream = await fetch(target, {
      method: req.method,
      headers,
      body,
      redirect: "manual"
    });

    res.statusCode = upstream.status;
    upstream.headers.forEach((value, name) => {
      const lower = name.toLowerCase();
      if (["connection", "transfer-encoding", "content-encoding", "content-length"].includes(lower)) return;
      if (lower === "location") {
        const rewritten = value.replace(
          /^https:\\/\\/frontend-api\\.clerk\\.services(?=\\/|$)/i,
          PROXY_URL
        );
        res.setHeader("Location", rewritten);
        return;
      }
      if (lower !== "set-cookie") res.setHeader(name, value);
    });

    if (typeof upstream.headers.getSetCookie === "function") {
      const cookies = upstream.headers.getSetCookie();
      if (cookies.length) res.setHeader("Set-Cookie", cookies);
    }

    if (req.method === "HEAD" || upstream.status === 204 || upstream.status === 304) {
      return res.end();
    }
    const responseBody = Buffer.from(await upstream.arrayBuffer());
    return res.end(responseBody);
  } catch (error) {
    return res.status(502).json({ error: "Clerk Frontend API proxy request failed." });
  }
};

module.exports.config = { api: { bodyParser: false } };
