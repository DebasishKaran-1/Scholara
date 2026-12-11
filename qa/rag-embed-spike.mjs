import { pipeline } from "@huggingface/transformers";
import fs from "node:fs";
// Feasibility spike for M5: embeds the evaluation set with a small local model and prints dense recall. Not part of the app or its tests.
// Run from an empty scratch directory:  npm init -y && npm i @huggingface/transformers && node rag-embed-spike.mjs [model]
// (copy this file there; FIXTURE points at the repository copy of the evaluation set).
const FIXTURE = process.env.FIXTURE ?? "tests/fixtures/retrieval-eval.json";
const data = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
const t0 = Date.now();
const ex = await pipeline("feature-extraction", process.argv[2] ?? "Xenova/all-MiniLM-L6-v2", { dtype: "q8" });
console.log("load ms", Date.now() - t0);
const emb = async (texts) => (await ex(texts, { pooling: "mean", normalize: true })).tolist();
const t1 = Date.now();
const P = await emb(data.passages.map((p) => p.text));
console.log("embed passages ms", Date.now() - t1, "dim", P[0].length);
const Q = await emb(data.queries.map((q) => q.q));
const U = await emb(data.unrelated);
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
fs.writeFileSync("vectors.json", JSON.stringify({ P, Q, U }));
let r3 = 0, rr = 0; const kinds = {};
data.queries.forEach((q, qi) => {
  const rank = P.map((v, i) => [dot(Q[qi], v), data.passages[i].id]).sort((a, b) => b[0] - a[0]).map((x) => x[1]).findIndex((id) => q.expect.includes(id));
  const k = (kinds[q.kind] ??= { n: 0, r3: 0 }); k.n++;
  if (rank >= 0 && rank < 3) { r3++; k.r3++; }
  if (rank >= 0 && rank < 10) rr += 1 / (rank + 1);
});
console.log("dense recall@3", r3 / data.queries.length, "mrr", rr / data.queries.length, JSON.stringify(kinds));
