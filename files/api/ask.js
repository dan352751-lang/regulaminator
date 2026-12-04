const { PROMPT, DOC } = require("../_data.js");

function parse(text) {
  let t = String(text || "").replace(/```json|```/g, "").trim();
  const i = t.indexOf("{"), j = t.lastIndexOf("}");
  if (i < 0 || j <= i) return null;
  try {
    const o = JSON.parse(t.slice(i, j + 1));
    if (!o || !o.odpowiedz) return null;
    const st = o.status === "ok" || o.status === "poza" ? o.status : "brak";
    return { status: st, odpowiedz: String(o.odpowiedz), podstawa: o.podstawa ? String(o.podstawa) : "" };
  } catch (e) { return null; }
}

async function callGemini(model, key, payload) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 25000);
  try {
    return await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(payload),
      signal: ctl.signal,
    });
  } finally { clearTimeout(timer); }
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "method" });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: "no_key" });
  let q = "";
  try {
    const b = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    q = String((b && b.question) || "").trim().slice(0, 500);
  } catch (e) {}
  if (!q) return res.status(400).json({ error: "empty" });

  const model = process.env.GEMINI_MODEL_OVERRIDE || "gemini-flash-lite-latest";
  const system = PROMPT + "\n\n=== DOKUMENTY ===\n" + DOC + "\n=== KONIEC DOKUMENTÓW ===";
  const payload = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: "Pytanie studenta:\n" + q }] }],
    generationConfig: { temperature: 0.2, maxOutputTokens: 1200, responseMimeType: "application/json" },
  };
  const fallback = "gemini-2.0-flash";
  const plan = [[model, 0], [model, 1500], [fallback, 2500]];
  try {
    let r = null, used = model;
    for (let i = 0; i < plan.length; i++) {
      if (plan[i][1]) await new Promise((x) => setTimeout(x, plan[i][1]));
      used = plan[i][0];
      try { r = await callGemini(used, key, payload); }
      catch (err) { if (i === plan.length - 1) throw err; continue; }
      if (r.status !== 503 && r.status !== 500) break;
    }
    if (r.status === 429) return res.status(429).json({ error: "rate_limited" });
    if (!r.ok) {
      let msg = "";
      try { msg = ((await r.json()).error || {}).message || ""; } catch (e) {}
      return res.status(502).json({ error: "upstream", status: r.status, model: used, message: String(msg).slice(0, 200) });
    }
    const j = await r.json();
    const text = ((j.candidates || [])[0] || {}).content?.parts?.map((p) => p.text || "").join("") || "";
    const out = parse(text);
    if (!out) return res.status(502).json({ error: "bad_format", sample: text.slice(0, 200) });
    return res.status(200).json(out);
  } catch (e) {
    return res.status(504).json({ error: e && e.name === "AbortError" ? "timeout" : "fetch" });
  }
};
