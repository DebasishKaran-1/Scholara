// Live check of /api/ai/chat against the real Groq Free API. Run with a server started WITHOUT AI_PROVIDER=mock
// and with GROQ_API_KEY set. Sends a handful of small requests (well inside the free limits) and prints only
// event types, counts and short answers, never keys. Usage: BASE=http://localhost:3000 node qa/live-groq.mjs
const BASE = process.env.BASE || "http://localhost:3000";
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + detail : ""}`); };

async function chat(body) {
  const res = await fetch(`${BASE}/api/ai/chat`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify(body) });
  const events = [];
  if (res.headers.get("content-type")?.includes("json") && !res.headers.get("content-type")?.includes("x-ndjson")) {
    return { status: res.status, events, json: await res.json().catch(() => null) };
  }
  const text = await res.text();
  for (const l of text.split("\n")) { try { if (l.trim()) events.push(JSON.parse(l)); } catch {} }
  return { status: res.status, events, text };
}
const answer = (evs) => evs.filter((e) => e.type === "text").map((e) => e.text ?? e.delta ?? "").join("");
const passages = [
  { kind: "source", cls: "source", label: "Okafor 2021", text: "Okafor (2021) surveyed 412 undergraduates and found that spaced retrieval practice raised exam scores by 14 percent compared with massed study.", ref: { sourceId: "S1" } },
  { kind: "source", cls: "source", label: "Lindqvist 2019", text: "Lindqvist (2019) reported that sleep restriction to five hours reduced working-memory accuracy by 9 percent in a sample of 60 adults.", ref: { sourceId: "S2" } },
];

const st = await (await fetch(`${BASE}/api/ai/status`)).json();
check("status reports Groq available", st.available === true || st.mode === "groq" || st.provider === "groq", JSON.stringify({ ...st, key: undefined }).slice(0, 160));

// 1. grounded answer with citations
const a = await chat({ question: "What did Okafor find about spaced retrieval practice?", scope: "project", passages, history: [] });
const ids = new Set(a.events.filter((e) => e.type === "citation").map((e) => JSON.stringify(e).match(/S\d/)?.[0]).filter(Boolean));
check("grounded: stream completes", a.status === 200 && a.events.some((e) => e.type === "done"), `status=${a.status} types=${[...new Set(a.events.map((e) => e.type))].join(",")}`);
check("grounded: answer mentions the real finding", /14/.test(answer(a.events)), answer(a.events).slice(0, 200).replace(/\s+/g, " "));
check("grounded: every citation points at a supplied passage", a.events.filter((e) => e.type === "citation").length > 0 && [...ids].every((i) => ["S1", "S2"].includes(i)), [...ids].join(","));

// 2. question the context cannot answer: must not invent
const b = await chat({ question: "What was the sample size in Nakamura (2023) on caffeine and attention?", scope: "project", passages, history: [] });
const bt = answer(b.events);
check("unsupported: does not fabricate a Nakamura figure", b.status === 200 && !/Nakamura.{0,80}\b\d{2,}\b/i.test(bt.replace(/2023/g, "")) && b.events.every((e) => e.type !== "citation" || /S\d/.test(JSON.stringify(e))), bt.slice(0, 220).replace(/\s+/g, " "));

// 3. no context at all
const c = await chat({ question: "Summarise the evidence on spaced repetition.", scope: "project", passages: [], history: [], retrieval: { noResearchMatched: true } });
check("no context: no citations are produced", c.status === 200 && c.events.filter((e) => e.type === "citation").length === 0, answer(c.events).slice(0, 200).replace(/\s+/g, " "));

// 4. malformed request is rejected, not forwarded
const d = await chat({ question: "", scope: "project", passages: [] });
check("invalid request is rejected with 400", d.status === 400, String(d.status));

console.log(`\nlive groq: ${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
