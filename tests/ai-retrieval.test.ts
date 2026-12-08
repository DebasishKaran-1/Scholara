import { describe, expect, it } from "vitest";
import { collectCandidates, type ResearchSnapshot, sourceLabel, splitPassage } from "../lib/ai/retrieval/collect";
import { rankPassages } from "../lib/ai/retrieval/rank";
import { queryTerms, tokenize } from "../lib/ai/retrieval/tokenize";
import type { Evidence, PdfFile } from "../lib/types";
import { att, cite, project, src, T0 } from "./helpers";

const ev = (id: string, sourceId: string, excerpt: string, over: Partial<Evidence> = {}): Evidence => ({
  id,
  sourceId,
  type: "quotation",
  excerpt,
  notes: "",
  tags: [],
  origin: "manual",
  createdAt: T0,
  updatedAt: T0,
  ...over,
});
const pdf = (id: string, sourceId: string, status: PdfFile["extraction"]["status"] = "done"): PdfFile => ({
  id,
  sourceId,
  filename: `${id}.pdf`,
  size: 1,
  hash: id,
  pageCount: 2,
  importedAt: T0,
  extraction: { status, updatedAt: T0 },
});

function snapshot(over: Partial<ResearchSnapshot> = {}): ResearchSnapshot {
  return {
    projects: [project("p1", { d1: `<h2>Results</h2><p>Attention improves translation ${cite("S1")}.</p>`, d2: "<p>Unrelated gardening notes.</p>" })],
    activeDocId: "d1",
    sources: [src("S1", { title: "Attention is all you need", abstract: "Transformers use attention." }), src("S2", { title: "Gardening" }), src("S3", { deletedAt: 1, title: "Deleted attention" })],
    attachments: [att("d1", "S2")],
    evidence: [ev("ev-1", "S1", "Self-attention layers are fast.", { notes: "My view: attention matters", tags: ["attention"] }), ev("ev-2", "GONE", "attention orphan")],
    evidenceLinks: [],
    files: [pdf("pdf-1", "S1"), pdf("pdf-2", "S1", "no-text"), pdf("pdf-3", "S3")],
    readPages: async (id) => (id === "pdf-1" ? ["Page one about attention heads.", "Page two about training."] : undefined),
    ...over,
  };
}

describe("tokenize", () => {
  it("folds case and accents, drops punctuation and stop words, keeps numbers", () => {
    expect(tokenize("The Café's RÉSUMÉ, of 2017 and a 3")).toEqual(["cafe", "resume", "2017", "3"]);
    expect(queryTerms("attention attention the")).toEqual(["attention"]);
  });
});

describe("rankPassages", () => {
  it("ranks by BM25, applies boosts, keeps pinned first and drops non-matches", () => {
    const items = [
      { text: "nothing relevant here" },
      { text: "attention attention attention" },
      { text: "attention once", boost: 3 },
      { text: "pinned selection", pinned: true },
    ];
    const r = rankPassages("attention", items);
    expect(r[0].item.text).toBe("pinned selection");
    expect(r.map((x) => x.item.text)).not.toContain("nothing relevant here");
    expect(r[1].item.text).toBe("attention once");
  });

  it("is deterministic for equal scores (input order)", () => {
    const r = rankPassages("x1", [{ text: "x1 a" }, { text: "x1 b" }]);
    expect(r.map((x) => x.item.text)).toEqual(["x1 a", "x1 b"]);
  });

  it("matches keywords that are not sent (authors, tags)", () => {
    const r = rankPassages("lovelace", [{ text: "abstract", keywords: "Lovelace" }]);
    expect(r).toHaveLength(1);
  });
});

describe("splitPassage", () => {
  it("keeps short text whole and splits long text at sentence ends", () => {
    expect(splitPassage("Short.")).toEqual(["Short."]);
    const long = "Sentence number one is here. ".repeat(100);
    const parts = splitPassage(long, 200);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(200);
    expect(splitPassage("x".repeat(450), 200)).toHaveLength(3);
    expect(splitPassage("   ")).toEqual([]);
  });
});

describe("collectCandidates", () => {
  it("collects draft, sources, evidence, notes and PDF pages, and reports what it skipped", async () => {
    const { candidates, skipped } = await collectCandidates(snapshot(), "document");
    const kinds = candidates.map((c) => c.kind);
    expect(kinds).toContain("draft");
    expect(kinds).toContain("source");
    expect(kinds).toContain("evidence");
    expect(kinds).toContain("note");
    expect(candidates.filter((c) => c.kind === "pdf").map((c) => c.ref.page)).toEqual([1, 2]);
    expect(skipped).toEqual({ pdfsWithoutText: 1, pdfsOfDeletedSources: 1, evidenceOfMissingSources: 1, deletedSources: 1 });
    // Never offers deleted sources or orphaned evidence.
    expect(candidates.some((c) => c.ref.sourceId === "S3" || c.ref.evidenceId === "ev-2")).toBe(false);
  });

  it("renders the draft's citations, labels draft passages and only reads the active document in document scope", async () => {
    const { candidates } = await collectCandidates(snapshot(), "document");
    const draft = candidates.filter((c) => c.kind === "draft");
    expect(draft).toHaveLength(1);
    expect(draft[0].text).toContain("(Lovelace, 2020)");
    expect(draft[0].label).toContain("Results");
  });

  it("reads every project document in project scope and prefers live editor HTML", async () => {
    const { candidates } = await collectCandidates(snapshot({ html: { d2: "<p>Live unsaved edit</p>" } }), "project");
    expect(candidates.filter((c) => c.kind === "draft").map((c) => c.text)).toContain("Live unsaved edit");
  });

  it("pins the full selection first, untrimmed", async () => {
    const sel = "s".repeat(1000);
    const { candidates } = await collectCandidates(snapshot(), "selection", sel);
    expect(candidates[0]).toMatchObject({ kind: "selection", text: sel, pinned: true });
  });

  it("boosts sources attached to or cited in the active document", async () => {
    const { candidates } = await collectCandidates(snapshot(), "document");
    const s1 = candidates.find((c) => c.kind === "source" && c.ref.sourceId === "S1")!;
    const s2 = candidates.find((c) => c.kind === "source" && c.ref.sourceId === "S2")!;
    expect(s1.boost).toBeGreaterThan(1);
    expect(s2.boost).toBeGreaterThan(s1.boost!);
    expect(sourceLabel(src("X", { authors: [{ family: "Turing" }], year: 1950 }))).toBe("Turing (1950)");
  });

  it("ranks 100 PDFs × 200 pages within the M3-I performance envelope", async () => {
    const files = Array.from({ length: 100 }, (_, i) => pdf(`pdf-${i}`, "S1"));
    const page = "Training dynamics of recurrent networks under noise with careful regularisation and evaluation. ".repeat(6);
    const pages = Array.from({ length: 200 }, () => page);
    const needle = pages.map((p, i) => (i === 137 ? `${p} The needle phrase quantum gardening appears.` : p));
    const snap = snapshot({ files, readPages: async (id) => (id === "pdf-42" ? needle : pages) });
    const t0 = performance.now();
    const { candidates } = await collectCandidates(snap, "document");
    const ranked = rankPassages("quantum gardening", candidates);
    const ms = performance.now() - t0;
    expect(ranked[0].item.text).toContain("quantum gardening");
    expect(ranked[0].item.ref).toMatchObject({ fileId: "pdf-42", page: 138 });
    expect(ms).toBeLessThan(3000);
  });
});

describe("rankPassages coverage", () => {
  it("prefers a passage matching all query words over a short, boosted one matching one word", () => {
    const long = "Words about many unrelated things in this page ".repeat(8);
    const r = rankPassages("quantum gardening", [
      { text: "Gardening 2020", boost: 1.6 },
      { text: `${long} quantum gardening` },
    ]);
    expect(r[0].item.text).toContain("quantum gardening");
  });
});
