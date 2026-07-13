// Vercel serverless function. Fetches the USD->GBP rate server-side so the
// browser never has to make a cross-origin request (and never hits CORS).
export default async function handler(req, res) {
  try {
    const response = await fetch("https://api.frankfurter.dev/v1/latest?base=USD&symbols=GBP");
    if (!response.ok) {
      throw new Error(`Upstream FX API returned ${response.status}`);
    }
    const data = await response.json();
    const rate = data?.rates?.GBP;
    if (!rate) {
      throw new Error("No GBP rate found in upstream response");
    }
    res.setHeader("Cache-Control", "s-maxage=3600, stale-while-revalidate=86400");
    res.status(200).json({ rate, date: data.date });
  } catch (err) {
    console.error("FX rate fetch failed:", err);
    res.status(502).json({ error: err.message || "FX lookup failed" });
  }
}
