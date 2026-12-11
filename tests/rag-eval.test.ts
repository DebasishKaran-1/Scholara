import { describe, expect, it } from "vitest";
import { evaluateRetrieval, type EvalQuery } from "../lib/ai/rag/eval";
import { rankPassages } from "../lib/ai/retrieval/rank";
import { fuseRanks } from "../lib/ai/rag/hybrid";
import { rankHybrid } from "../lib/ai/rag/rank-hybrid";
import { createSemanticRanker } from "../lib/ai/rag/semantic";
import { createMemoryVectorStore } from "../lib/ai/rag/memory-store";
import data from "./fixtures/retrieval-eval.json";
import vectors from "./fixtures/retrieval-eval.vectors.json";

const passages = data.passages as { id: string; topic: string; text: string }[];
const queries = data.queries as EvalQuery[];

export const lexical = async (q: string) => rankPassages(q, passages).map((r) => r.item.id);

describe("M5 retrieval evaluation set", () => {
  it("is well formed: unique ids, every expected passage exists, three kinds", () => {
    expect(new Set(passages.map((p) => p.id)).size).toBe(passages.length);
    for (const q of queries) for (const id of q.expect) expect(passages.some((p) => p.id === id)).toBe(true);
    expect(new Set(queries.map((q) => q.kind))).toEqual(new Set(["overlap", "paraphrase", "specific", "exact"]));
    expect(queries.length).toBeGreaterThanOrEqual(36);
  });
  it("hybrid and dense results on the recorded embeddings", async () => {
    const store = createMemoryVectorStore();
    await store.upsert(passages.map((p, i) => ({ id: p.id, projectId: "p", vector: Float32Array.from(vectors.passages[i]) })));
    const qv = new Map(queries.map((q, i) => [q.q, Float32Array.from(vectors.queries[i])]));
    const dense = async (q: string) => (await store.query(qv.get(q)!, 10, "p")).map((h) => h.id);
    const hybrid = async (q: string) => fuseRanks([await lexical(q), await dense(q)]).slice(0, 10);
    const w = (wl: number, wd: number) => async (q: string) => fuseRanks([await lexical(q), await dense(q)], { weights: [wl, wd] }).slice(0, 10);
    for (const [name, f] of [["dense", dense], ["hybrid", hybrid], ["w1-2", w(1, 2)], ["w1-3", w(1, 3)], ["w1-4", w(1, 4)]] as const) {
      const r = await evaluateRetrieval(queries, f);
      process.stdout.write(`${name.toUpperCase()} ${JSON.stringify({ ...r, misses: r.misses.length })}\n`);
    }
  });
  it("the shipped hybrid ranker beats the keyword baseline overall and never falls below it on any query kind", async () => {
    const known = new Map<string, Float32Array>();
    passages.forEach((p, i) => known.set(p.text, Float32Array.from(vectors.passages[i])));
    queries.forEach((q, i) => known.set(q.q, Float32Array.from(vectors.queries[i])));
    const semantic = createSemanticRanker({ id: "rec", dim: 384, embed: async (t) => t.map((x) => known.get(x) ?? new Float32Array(384)) }, createMemoryVectorStore());
    const keyword = await evaluateRetrieval(queries, lexical);
    const hybrid = await evaluateRetrieval(queries, async (q) => (await rankHybrid(q, passages, { semantic, projectId: "p" })).map((r) => r.item.id));
    process.stdout.write(`SHIPPED keyword r@3 ${keyword.recallAt3.toFixed(3)} mrr ${keyword.mrr.toFixed(3)} | hybrid r@3 ${hybrid.recallAt3.toFixed(3)} mrr ${hybrid.mrr.toFixed(3)} | ${Object.entries(hybrid.byKind).map(([k, v]) => `${k} ${v.recallAt3.toFixed(2)}/${keyword.byKind[k].recallAt3.toFixed(2)}`).join(" ")}\n`);
    expect(hybrid.recallAt3).toBeGreaterThan(keyword.recallAt3 + 0.1);
    expect(hybrid.mrr).toBeGreaterThan(keyword.mrr);
    for (const [kind, v] of Object.entries(hybrid.byKind)) expect(v.recallAt3, kind).toBeGreaterThanOrEqual(keyword.byKind[kind].recallAt3);
  });
  it("without a semantic ranker, or when it fails, the result is exactly the keyword ranking", async () => {
    const q = "quadratic cost of self-attention with input length";
    const base = rankPassages(q, passages).map((r) => r.item.id);
    expect((await rankHybrid(q, passages)).map((r) => r.item.id)).toEqual(base);
    const failing = createSemanticRanker({ id: "x", dim: 1, embed: async () => { throw new Error("x"); } }, createMemoryVectorStore());
    expect((await rankHybrid(q, passages, { semantic: failing, projectId: "p" })).map((r) => r.item.id)).toEqual(base);
  });
  it("lexical baseline", async () => {
    const r = await evaluateRetrieval(queries, lexical);
    process.stdout.write(`LEXICAL ${JSON.stringify({ ...r, misses: r.misses.length })}\n${r.misses.map((m) => ` miss: ${m.q} -> ${m.got.join(",")}`).join("\n")}\n`);
    expect(r.n).toBe(42);
  });
});
