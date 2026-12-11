// Summarises `wrangler tail --format json` output saved to a file: per route, how many requests, CPU time (when the tail reports it),
// and any outcome other than "ok" (for example exceededCpu). Usage: node scripts/summarize-tail.mjs tail.jsonl
import { readFileSync } from "node:fs";
const file = process.argv[2];
if (!file) { console.error("usage: node scripts/summarize-tail.mjs tail.jsonl"); process.exit(2); }
const num = (o, ...keys) => { for (const k of keys) { const v = o?.[k]; if (typeof v === "number") return v; } return undefined; };
const rows = [];
for (const line of readFileSync(file, "utf8").split("\n")) {
  let j; try { j = JSON.parse(line); } catch { continue; }
  const req = j.event?.request;
  if (!req) continue;
  let path = req.url ?? ""; try { path = new URL(path).pathname; } catch {}
  path = path.replace(/\/(_next\/static|pdfjs)\/.*/, "/$1/*").replace(/\/api\/(conversations|files)\/[^/]+(\/\w+)?/, "/api/$1/:id$2");
  rows.push({ route: `${req.method} ${path}`, outcome: j.outcome ?? "?", cpu: num(j, "cpuTime", "cpu_time_ms", "CPUTimeMs") ?? num(j.event, "cpuTime"), status: j.event?.response?.status, errors: (j.exceptions ?? []).length });
}
if (!rows.length) { console.log("No request events found in", file); process.exit(1); }
const by = new Map();
for (const r of rows) { if (!by.has(r.route)) by.set(r.route, []); by.get(r.route).push(r); }
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
console.log("route".padEnd(40), "n".padStart(4), "cpu p50".padStart(8), "cpu p95".padStart(8), "cpu max".padStart(8), "not-ok".padStart(7), "5xx".padStart(4));
for (const [route, rs] of [...by].sort((a, b) => Math.max(...b[1].map((r) => r.cpu ?? 0)) - Math.max(...a[1].map((r) => r.cpu ?? 0)))) {
  const c = rs.map((r) => r.cpu).filter((x) => x !== undefined);
  console.log(route.slice(0, 40).padEnd(40), String(rs.length).padStart(4), (c.length ? String(q(c, 0.5)) : "n/a").padStart(8), (c.length ? String(q(c, 0.95)) : "n/a").padStart(8), (c.length ? String(Math.max(...c)) : "n/a").padStart(8), String(rs.filter((r) => r.outcome !== "ok").length).padStart(7), String(rs.filter((r) => (r.status ?? 0) >= 500).length).padStart(4));
}
const bad = rows.filter((r) => r.outcome !== "ok");
console.log(`\n${rows.length} requests; ${bad.length} with an outcome other than "ok"${bad.length ? ": " + [...new Set(bad.map((r) => r.outcome))].join(", ") : ""}; CPU time reported for ${rows.filter((r) => r.cpu !== undefined).length}.`);
