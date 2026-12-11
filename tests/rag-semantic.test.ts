import { describe, expect, it } from "vitest";
import { createMemoryVectorStore } from "../lib/ai/rag/memory-store";
import { chunkId, createSemanticRanker, DEFAULT_MIN_SCORE } from "../lib/ai/rag/semantic";
import type { Embedder } from "../lib/ai/rag/types";
import data from "./fixtures/retrieval-eval.json";
import vectors from "./fixtures/retrieval-eval.vectors.json";

/** The embedder replays the vectors recorded by qa/rag-embed-spike.mjs (all-MiniLM-L6-v2), so these tests need no model. */
const passages = data.passages as { id: string; text: string }[];
const known = new Map<string, Float32Array>();
passages.forEach((p, i) => known.set(p.text, Float32Array.from(vectors.passages[i])));
data.queries.forEach((q, i) => known.set(q.q, Float32Array.from(vectors.queries[i])));
data.unrelated.forEach((q, i) => known.set(q, Float32Array.from(vectors.unrelated[i])));
const calls: string[][] = [];
const recorded: Embedder = { id: "recorded", dim: 384, embed: async (texts) => { calls.push([...texts]); return texts.map((t) => known.get(t) ?? new Float32Array(384)); } };
const items = passages.map((p) => ({ key: p.id, text: p.text }));

describe("similarity floor", () => {
  it("separates relevant from unrelated on the evaluation set", async () => {
    const store = createMemoryVectorStore();
    const r = createSemanticRanker(recorded, store, { minScore: 0 });
    const relevant: number[] = [];
    for (const q of data.queries) {
      const hits = (await r.rank(q.q, items, "p"))!;
      relevant.push(hits.find((h) => q.expect.includes(h.key))?.score ?? 0);
    }
    const unrelatedMax: number[] = [];
    for (const q of data.unrelated) unrelatedMax.push((await r.rank(q, items, "p"))![0].score);
    const lowestRelevant = Math.min(...relevant);
    const highestUnrelated = Math.max(...unrelatedMax);
    process.stdout.write(`FLOOR lowest relevant ${lowestRelevant.toFixed(3)} highest unrelated ${highestUnrelated.toFixed(3)}\n`);
    expect(DEFAULT_MIN_SCORE).toBeGreaterThan(highestUnrelated);
    expect(DEFAULT_MIN_SCORE).toBeLessThan(lowestRelevant);
  });
  it("with the floor, unrelated questions return nothing", async () => {
    const r = createSemanticRanker(recorded, createMemoryVectorStore());
    for (const q of data.unrelated) expect(await r.rank(q, items, "p")).toEqual([]);
  });
});

describe("index behaviour", () => {
  it("embeds each passage once and reuses it across queries", async () => {
    calls.length = 0;
    const r = createSemanticRanker(recorded, createMemoryVectorStore());
    await r.rank(data.queries[0].q, items, "p");
    const first = calls.flat().length;
    await r.rank(data.queries[1].q, items, "p");
    expect(first).toBe(items.length + 1);
    expect(calls.flat().length - first).toBe(1); // only the second query itself
  });
  it("a changed passage gets a new vector, the others are reused", async () => {
    calls.length = 0;
    const r = createSemanticRanker(recorded, createMemoryVectorStore());
    await r.rank("x", items, "p");
    calls.length = 0;
    await r.rank("x", [{ key: "a", text: "brand new text" }, ...items.slice(1)], "p");
    expect(calls.flat()).toEqual(["brand new text", "x"]);
  });
  it("is isolated by project: another project's vectors are never returned, even for identical text", async () => {
    const store = createMemoryVectorStore();
    const r = createSemanticRanker(recorded, store, { minScore: 0 });
    await r.rank("q", [{ key: "secret", text: passages[0].text }], "other");
    const hits = await r.rank(data.queries[0].q, [{ key: "mine", text: passages[1].text }], "mine-project");
    expect(hits!.map((h) => h.key)).toEqual(["mine"]);
    expect(chunkId("a", "e", "same")).not.toBe(chunkId("b", "e", "same"));
    expect(await store.query(known.get(data.queries[0].q)!, 10, "mine-project")).toHaveLength(1);
  });
  it("returns undefined, not an error, when the embedder fails", async () => {
    const bad: Embedder = { id: "bad", dim: 3, embed: async () => { throw new Error("no model"); } };
    expect(await createSemanticRanker(bad, createMemoryVectorStore()).rank("q", items, "p")).toBeUndefined();
  });
  it("clearProject removes only that project's vectors", async () => {
    const store = createMemoryVectorStore();
    await store.upsert([{ id: "1", projectId: "a", vector: Float32Array.from([1, 0]) }, { id: "2", projectId: "b", vector: Float32Array.from([1, 0]) }]);
    await store.clearProject("a");
    expect(await store.size()).toBe(1);
    expect(await store.has("2")).toBe(true);
  });
});
