module.exports = async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
  body = body && typeof body === "object" ? body : {};
  const query = String(body.query || "").trim();
  const type = String(body.type || "image").toLowerCase();
  if (!query) return res.status(400).json({ ok: false, error: "Enter a search query." });
  if (type !== "image") return res.status(400).json({ ok: false, error: "Only image search is supported here." });
  const key = process.env.GOOGLE_CSE_API_KEY;
  const cx = process.env.GOOGLE_CSE_CX;
  if (!key || !cx) {
    return res.status(503).json({ ok: false, error: "Google Images search needs GOOGLE_CSE_API_KEY and GOOGLE_CSE_CX configured in Vercel." });
  }
  try {
    const params = new URLSearchParams({ key, cx, q: query, searchType: "image", num: "10", safe: "active" });
    const upstream = await fetch("https://www.googleapis.com/customsearch/v1?" + params.toString(), {
      headers: { "Accept": "application/json" },
      signal: AbortSignal.timeout(12000)
    });
    const raw = await upstream.text();
    let data;
    try { data = JSON.parse(raw); } catch { data = {}; }
    if (!upstream.ok) {
      const message = data?.error?.message || "Google Images search request failed.";
      const reason = data?.error?.errors?.[0]?.reason || data?.error?.status || "GOOGLE_API_ERROR";
      console.error("Google Custom Search rejected request:", { status: upstream.status, reason, message });
      return res.status(502).json({
        ok: false,
        error: "Google Images rejected the API request: " + message,
        code: reason,
        hint: "In Google Cloud Console, enable the Custom Search API and check that the API key has no HTTP-referrer restriction for this server-side request. Restrict the key to the Custom Search API instead. Also check quota and billing."
      });
    }
    const results = (Array.isArray(data.items) ? data.items : []).map(item => ({
      title: item.title || "Image result",
      image: item.link || "",
      imageUrl: item.link || "",
      thumbnail: item.image?.thumbnailLink || item.pagemap?.cse_thumbnail?.[0]?.src || "",
      link: item.image?.contextLink || item.link || "",
      width: item.image?.width || null,
      height: item.image?.height || null
    })).filter(item => /^https?:\/\//i.test(item.image));
    return res.status(200).json({ ok: true, results, totalResults: data.searchInformation?.totalResults || "0" });
  } catch (error) {
    console.error("Google Images API error:", error);
    return res.status(502).json({ ok: false, error: error?.name === "TimeoutError" ? "Google Images search timed out. Try again." : "Google Images search is temporarily unavailable." });
  }
};
