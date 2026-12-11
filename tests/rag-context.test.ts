import { describe, expect, it } from "vitest";
import { createMemoryVectorStore } from "../lib/ai/rag/memory-store";
import { createSemanticRanker } from "../lib/ai/rag/semantic";
import type { Embedder } from "../lib/ai/rag/types";
import { findEvidenceForClaim } from "../lib/ai/finder/find";
import type { ResearchSnapshot } from "../lib/ai/retrieval/collect";
import { buildResearchContext } from "../lib/ai/research-context";
import type { Evidence } from "../lib/types";
import { att, project, src, T0 } from "./helpers";
import data from "./fixtures/retrieval-eval.json";
import vectors from "./fixtures/retrieval-eval.vectors.json";

/** M5 integration: semantic ranking inside the chat context builder and the claim finder, over the evaluation set. */

const passages = data.passages as { id: string; topic: string; text: string }[];
const known = new Map<string, Float32Array>();
passages.forEach((p, i) => known.set(p.text, Float32Array.from(vectors.passages[i])));
data.queries.forEach((q, i) => known.set(q.q, Float32Array.from(vectors.queries[i])));
const embedder: Embedder = { id: "rec", dim: 384, embed: async (t) => t.map((x) => known.get(x) ?? new Float32Array(384)) };

const ev = (id: string, sourceId: string, excerpt: string): Evidence => ({ id, sourceId, type: "finding", excerpt, notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 });
const inProject = passages.filter((p) => p.id !== "vaccine-A"); // the vaccine passage lives in ANOTHER project
const ws = (): ResearchSnapshot => ({
  projects: [project("p1", { d1: "<p>A draft.</p>" }), project("p2", { o: "<p>x</p>" })],
  activeDocId: "d1",
  sources: [...inProject.map((p) => src(`S-${p.id}`, { title: p.id, authors: [{ given: "A", family: p.id.replace(/\W/g, "") }] })), src("S-other", { title: "other" })],
  attachments: [...inProject.map((p) => att("d1", `S-${p.id}`)), att("o", "S-other")],
  evidence: [...inProject.map((p) => ev(`ev-${p.id}`, `S-${p.id}`, p.text)), ev("ev-other", "S-other", passages.find((p) => p.id === "vaccine-A")!.text)],
  evidenceLinks: [],
  files: [],
  readPages: async () => undefined,
});
const semantic = () => createSemanticRanker(embedder, createMemoryVectorStore());
const ask = (question: string, withSemantic: boolean) => buildResearchContext({ question, scope: "project", snapshot: ws(), pdfLibrary: "ready", ...(withSemantic ? { semantic: semantic() } : {}) });

describe("chat context with semantic ranking", () => {
  it("finds paraphrased evidence that the keyword ranking misses", async () => {
    const q = "higher pay floors did not cost young people their jobs";
    const without = await ask(q, false);
    const withIt = await ask(q, true);
    expect(without.body.passages.some((p) => /minimum wage by one dollar/.test(p.text))).toBe(false);
    const research = withIt.body.passages.filter((p) => p.ref.evidenceId);
    const rank = research.findIndex((p) => /minimum wage by one dollar/.test(p.text));
    expect(rank).toBeGreaterThanOrEqual(0);
    expect(rank).toBeLessThan(3);
    expect(research[rank].ref).toMatchObject({ evidenceId: "ev-wage-A", sourceId: "S-wage-A" });
  });
  it("keeps provenance and the project boundary: another project's passage is never retrieved, even when it is the closest match", async () => {
    const r = await ask("the jab cut the chance of falling ill almost entirely in the controlled study", true);
    expect(JSON.stringify(r.body)).not.toMatch(/reduced symptomatic infection by 95 percent/);
    expect(r.report.skipped.outsideProject.sources).toBe(1);
  });
  it("an unrelated question still matches nothing (the similarity floor), so nothing is sent", async () => {
    const r = await buildResearchContext({ question: "configuring a kubernetes ingress controller", scope: "document", snapshot: { ...ws(), evidence: [], sources: [], attachments: [] }, pdfLibrary: "ready", semantic: semantic() });
    expect(r.body.passages.filter((p) => p.kind !== "draft")).toHaveLength(0);
  });
  it("is identical to M4 when semantic search is off or fails", async () => {
    const q = "quadratic cost of self-attention with input length";
    const off = await ask(q, false);
    const failing = createSemanticRanker({ id: "x", dim: 1, embed: async () => { throw new Error("no"); } }, createMemoryVectorStore());
    const broken = await buildResearchContext({ question: q, scope: "project", snapshot: ws(), pdfLibrary: "ready", semantic: failing });
    expect(broken.body).toEqual(off.body);
  });
  it("every sent passage is in the report with its marker, so citations validate against what was actually retrieved", async () => {
    const r = await ask("tiny pieces of debris end up inside shellfish", true);
    expect(r.report.sent.map((p) => p.marker)).toEqual(r.body.passages.map((_, i) => `P${i + 1}`));
    expect(r.report.sent.every((p) => p.fp)).toBe(true);
  });
});

describe("claim finder with semantic ranking", () => {
  it("matches by meaning and says so when no word is shared", async () => {
    const r = await findEvidenceForClaim(ws(), "teenagers glued to their feeds feel more isolated", 5, semantic());
    expect(r.matches[0].ref.evidenceId).toBe("ev-social-A");
    expect(r.matches[0].matched).toEqual(expect.not.arrayContaining(["lonely"]));
  });
  it("without a ranker it is the keyword finder", async () => {
    const r = await findEvidenceForClaim(ws(), "teenagers glued to their feeds feel more isolated", 5);
    expect(r.matches.some((m) => m.ref.evidenceId === "ev-social-A")).toBe(false);
  });
});
