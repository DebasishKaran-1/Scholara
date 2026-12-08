import { describe, expect, it } from "vitest";
import { DEFAULT_BUDGET } from "../lib/ai/budget";
import { createMemoryConversationStore, QUOTE_SNAPSHOT_CHARS, type StoredMessage } from "../lib/ai/conversation";
import {
  anchorPassages,
  applyProjectBoundary,
  buildResearchContext,
  type ContextRequest,
  diversify,
  MAX_PDF_PIECES_PER_FILE,
  shortenText,
} from "../lib/ai/research-context";
import type { Candidate, ResearchSnapshot } from "../lib/ai/retrieval/collect";
import { rankPassages } from "../lib/ai/retrieval/rank";
import type { DocumentEvidence, Evidence, PdfFile, Project } from "../lib/types";
import { att, cite, project, src, T0 } from "./helpers";

/** M4-B context builder. Pure: no key, no network. */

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
const link = (documentId: string, evidenceId: string): DocumentEvidence => ({ documentId, evidenceId, addedAt: T0 });

const DOC1 = `<h2>Introduction</h2><p>This review traces neural architectures ${cite("S1")}.</p><p>Second intro paragraph.</p><h2>Methods</h2><p>We compare transformers and recurrent models.</p>`;

function workspace(over: Partial<ResearchSnapshot> = {}): ResearchSnapshot {
  const p1 = project("p1", { d1: DOC1, d2: "<p>Notes about tokenisation and attention budgets.</p>", empty: "" });
  const p2 = project("p2", { other: "<p>Secret other-project attention draft.</p>" });
  return {
    projects: [p1, p2],
    activeDocId: "d1",
    sources: [
      src("S1", { title: "Attention is all you need", abstract: "Transformers rely on attention." }),
      src("S2", { title: "Recurrent networks" }),
      src("S9", { title: "Attention in another project" }),
      src("S8", { title: "Unused attention library source" }),
      src("SD", { title: "Deleted attention", deletedAt: 5 }),
    ],
    attachments: [att("d1", "S1"), att("d2", "S2"), att("other", "S9"), att("d1", "SD")],
    evidence: [
      ev("ev-1", "S1", "Self-attention layers are fast to compute in parallel.", { pdf: { fileId: "pdf-1", page: 1 } }),
      ev("ev-9", "S9", "Other project attention evidence."),
      ev("ev-8", "S8", "Linked attention evidence of an unattached source."),
    ],
    evidenceLinks: [link("other", "ev-9"), link("d2", "ev-8")],
    files: [pdf("pdf-1", "S1"), pdf("pdf-2", "S1", "no-text"), pdf("pdf-9", "S9")],
    readPages: async (id) =>
      id === "pdf-1" ? ["Intro text. Self-attention layers are fast to compute in parallel. More text about attention heads.", "Page two about attention training."] : id === "pdf-9" ? ["Other project attention PDF."] : undefined,
    ...over,
  };
}

const req = (over: Partial<ContextRequest> = {}): ContextRequest => ({ question: "What about attention?", scope: "document", snapshot: workspace(), pdfLibrary: "ready", ...over });

describe("project boundary (strict)", () => {
  it("keeps only the active project's documents and the research attached, cited or linked there", () => {
    const b = applyProjectBoundary(workspace());
    expect(b.snapshot.projects.map((p) => p.id)).toEqual(["p1"]);
    // S1 attached+cited, S2 attached to d2, S8 via evidence linked to d2, SD attached (deleted: counted later)
    expect(b.snapshot.sources.map((s) => s.id).sort()).toEqual(["S1", "S2", "S8", "SD"]);
    expect(b.snapshot.evidence.map((e) => e.id).sort()).toEqual(["ev-1", "ev-8"]);
    expect(b.snapshot.files.map((f) => f.id).sort()).toEqual(["pdf-1", "pdf-2"]);
    expect(b.outside).toEqual({ sources: 1, evidence: 1, files: 1 });
  });

  it("never reads a PDF outside the project, even when asked directly", async () => {
    const b = applyProjectBoundary(workspace());
    expect(await b.snapshot.readPages("pdf-9")).toBeUndefined();
    expect(await b.snapshot.readPages("pdf-1")).toBeDefined();
  });

  it("sends nothing from another project, in any scope", async () => {
    for (const scope of ["document", "project", "selection"] as const) {
      const r = await buildResearchContext(req({ scope, selection: "attention", question: "attention other project secret" }));
      const all = JSON.stringify(r.body);
      expect(all).not.toMatch(/Secret other-project|Other project attention|S9|pdf-9|ev-9/);
    }
  });

  it("with no open document, collects nothing and counts the whole library as outside", async () => {
    const r = await buildResearchContext(req({ snapshot: workspace({ activeDocId: null }) }));
    expect(r.body.passages).toEqual([]);
    expect(r.nothingToSend).toBe(true);
    expect(r.report.skipped.outsideProject.sources).toBe(4);
  });

  it("uses live editor HTML when deciding which sources are cited", () => {
    const b = applyProjectBoundary(workspace({ html: { d1: `<p>${cite("S9")}</p>` } }));
    expect(b.snapshot.sources.some((s) => s.id === "S9")).toBe(true);
  });
});

describe("anchors", () => {
  it("adds the outline and the first paragraph under each heading, labelled as the user's draft", () => {
    const a = anchorPassages(applyProjectBoundary(workspace()).snapshot, 750);
    expect(a.map((x) => x.label)).toEqual(["Your draft “d1”, outline", "Your draft “d1”, Introduction", "Your draft “d1”, Methods"]);
    expect(a[0].text).toBe("Headings: Introduction · Methods");
    expect(a.every((x) => x.kind === "draft" && x.ref.documentId === "d1")).toBe(true);
    expect(a[1].text).toMatch(/^This review traces neural architectures \(Lovelace, 2020\)\.$/);
  });

  it("stays within its token share", () => {
    expect(anchorPassages(applyProjectBoundary(workspace()).snapshot, 30).length).toBeLessThan(3);
    expect(anchorPassages(applyProjectBoundary(workspace()).snapshot, 0)).toEqual([]);
  });

  it("gives a generic document question something to work with", async () => {
    const r = await buildResearchContext(req({ question: "Summarise the main argument of this document" }));
    expect(r.report.anchors).toBeGreaterThanOrEqual(2);
    expect(r.nothingToSend).toBe(false);
    expect(r.report.researchMatched).toBe(false);
  });

  it("are not added in selection scope", async () => {
    const r = await buildResearchContext(req({ scope: "selection", selection: "Some selected words", question: "Explain" }));
    expect(r.report.anchors).toBe(0);
    expect(r.body.passages[0]).toMatchObject({ kind: "selection", text: "Some selected words" });
  });
});

describe("selection cap", () => {
  it("shortens an over-long selection at a sentence end and keeps it first, never dropping it", async () => {
    const long = Array.from({ length: 400 }, (_, i) => `Sentence number ${i} about attention.`).join(" ");
    const r = await buildResearchContext(req({ scope: "selection", selection: long }));
    expect(r.body.passages[0].kind).toBe("selection");
    expect(r.report.selectionShortened).toBe(true);
    expect(r.body.passages[0].text.endsWith(".…")).toBe(true);
    expect(r.report.estimatedInputTokens).toBeLessThanOrEqual(DEFAULT_BUDGET.maxInputTokens);
  });

  it("leaves short text alone and cuts at a word when there is no sentence end", () => {
    expect(shortenText(" short ", 100)).toEqual({ text: "short", shortened: false });
    const s = shortenText("word ".repeat(100), 50);
    expect(s.shortened).toBe(true);
    expect(s.text.length).toBeLessThanOrEqual(50);
    expect(s.text.endsWith("word…")).toBe(true);
  });
});

describe("follow-up retrieval (secondary query)", () => {
  const items = [{ text: "limitations of recurrent networks" }, { text: "unrelated cooking" }, { text: "transformer limitations and costs" }];

  it("without a secondary query, ranking is unchanged", () => {
    expect(rankPassages("limitations", items)).toEqual(rankPassages("limitations", items, {}));
    expect(rankPassages("limitations", items, { secondaryQuery: "  " }).map((r) => r.score)).toEqual(rankPassages("limitations", items).map((r) => r.score));
  });

  it("the previous question's topic lifts matching passages at half weight", () => {
    const r = rankPassages("what about its limitations", items, { secondaryQuery: "tell me about the transformer" });
    expect(r[0].item.text).toBe("transformer limitations and costs");
    const alone = rankPassages("transformer", items)[0].score;
    const secondaryOnly = rankPassages("zzz", items, { secondaryQuery: "transformer" })[0].score;
    expect(secondaryOnly).toBeLessThan(alone);
    expect(secondaryOnly).toBeGreaterThan(0);
  });

  it("is used by the context builder", async () => {
    const r = await buildResearchContext(req({ question: "What are its weaknesses?", previousQuestion: "Tell me about recurrent networks" }));
    expect(r.body.passages.some((p) => p.ref.sourceId === "S2")).toBe(true);
  });
});

describe("duplicates and diversity", () => {
  const c = (over: Partial<Candidate>): Candidate => ({ kind: "pdf", label: "L", text: "t", ref: {}, ...over });

  it("drops PDF page text that contains an evidence excerpt from the same page, keeping the evidence", () => {
    const ranked = [
      c({ kind: "pdf", text: "Intro. The excerpt captured from page one is here. More.", ref: { sourceId: "S1", fileId: "f", page: 1 } }),
      c({ kind: "evidence", text: "The excerpt captured from page one is here.", ref: { sourceId: "S1", fileId: "f", page: 1, evidenceId: "e" } }),
      c({ kind: "pdf", text: "Page two has the excerpt captured from page one is here too.", ref: { sourceId: "S1", fileId: "f", page: 2 } }),
    ].map((item) => ({ item, score: 1 }));
    const d = diversify(ranked);
    expect(d.list.map((r) => r.item.ref.page)).toEqual([1, 2]);
    expect(d.list[0].item.kind).toBe("evidence");
    expect(d.duplicates).toBe(1);
  });

  it("drops identical text and moves passages beyond the per-file cap to the end", () => {
    const ranked = [
      ...Array.from({ length: MAX_PDF_PIECES_PER_FILE + 1 }, (_, i) => c({ text: `piece ${i}`, ref: { fileId: "f", sourceId: "S1", page: i + 1 } })),
      c({ text: "piece 0", ref: { fileId: "g", sourceId: "S2", page: 1 } }),
      c({ text: "other source", ref: { fileId: "g", sourceId: "S2", page: 2 } }),
    ].map((item) => ({ item, score: 1 }));
    const d = diversify(ranked);
    expect(d.duplicates).toBe(1);
    expect(d.list.map((r) => r.item.text)).toEqual(["piece 0", "piece 1", "piece 2", "other source", "piece 3"]);
  });

  it("caps evidence, notes and source details per source, independently of that source's PDF pieces", () => {
    const ranked = [
      ...Array.from({ length: 3 }, (_, i) => c({ text: `pdf ${i}`, ref: { fileId: "f", sourceId: "S1", page: i + 1 } })),
      ...Array.from({ length: 5 }, (_, i) => c({ kind: "evidence", text: `ev ${i}`, ref: { sourceId: "S1", evidenceId: `e${i}` } })),
    ].map((item) => ({ item, score: 1 }));
    expect(diversify(ranked).list.map((r) => r.item.text)).toEqual(["pdf 0", "pdf 1", "pdf 2", "ev 0", "ev 1", "ev 2", "ev 3", "ev 4"]);
  });

  it("never emits empty passages", () => {
    expect(diversify([{ item: c({ text: "   " }), score: 1 }]).list).toEqual([]);
  });
});

describe("graceful states and the report", () => {
  it("reports skipped research: PDFs without text, deleted sources, records outside the project", async () => {
    const r = await buildResearchContext(req());
    expect(r.report.skipped).toMatchObject({ pdfsWithoutText: 1, deletedSources: 1, pdfsNotSearched: 0, outsideProject: { sources: 1, evidence: 1, files: 1 } });
    expect(r.report.pdfLibrary).toBe("ready");
  });

  it("does not search PDFs while the library is loading or unavailable, and counts them", async () => {
    for (const state of ["loading", "unavailable"] as const) {
      let reads = 0;
      const r = await buildResearchContext(req({ pdfLibrary: state, snapshot: workspace({ readPages: async () => (reads++, ["attention"]) }) }));
      expect(reads).toBe(0);
      expect(r.report.skipped.pdfsNotSearched).toBe(2);
      expect(r.body.passages.some((p) => p.kind === "pdf")).toBe(false);
    }
  });

  it("an empty document in an empty project has nothing to send", async () => {
    const empty: Project = project("solo", { blank: "<p></p>" });
    const r = await buildResearchContext(req({ snapshot: { ...workspace(), projects: [empty], activeDocId: "blank" } }));
    expect(r.report.emptyDocument).toBe(true);
    expect(r.nothingToSend).toBe(true);
  });

  it("history alone is still worth sending (follow-ups such as 'shorten that')", async () => {
    const empty: Project = project("solo", { blank: "" });
    const r = await buildResearchContext(req({ snapshot: { ...workspace(), projects: [empty], activeDocId: "blank" }, history: [{ role: "user", text: "q" }, { role: "assistant", text: "a" }] }));
    expect(r.nothingToSend).toBe(false);
    expect(r.report.historyTurns).toBe(2);
  });

  it("evidence of a deleted source is never sent", async () => {
    const snap = workspace({ evidence: [ev("ev-d", "SD", "attention evidence of deleted source")], evidenceLinks: [link("d1", "ev-d")] });
    const r = await buildResearchContext(req({ snapshot: snap }));
    expect(r.body.passages.some((p) => p.ref.evidenceId === "ev-d")).toBe(false);
    expect(r.report.skipped.evidenceOfMissingSources).toBe(1);
  });

  it("records every sent passage with marker, ids, page and a bounded snapshot, in send order", async () => {
    const r = await buildResearchContext(req({ question: "self-attention parallel" }));
    expect(r.report.sent.length).toBe(r.body.passages.length);
    r.report.sent.forEach((s, i) => {
      expect(s.marker).toBe(`P${i + 1}`);
      expect(s.ref).toEqual(r.body.passages[i].ref);
      expect(s.quote.length).toBeLessThanOrEqual(QUOTE_SNAPSHOT_CHARS);
    });
    const evidence = r.report.sent.find((s) => s.kind === "evidence");
    expect(evidence?.ref).toEqual({ sourceId: "S1", evidenceId: "ev-1", fileId: "pdf-1", page: 1 });
    expect(r.report.researchMatched).toBe(true);
  });

  it("stays within the budget and is deterministic", async () => {
    const big = Array.from({ length: 60 }, (_, i) => `Attention page ${i}. `.repeat(60));
    const snap = workspace({ readPages: async (id) => (id === "pdf-1" ? big : undefined) });
    const a = await buildResearchContext(req({ snapshot: snap }));
    const b = await buildResearchContext(req({ snapshot: snap }));
    expect(a).toEqual(b);
    expect(a.report.estimatedInputTokens).toBeLessThanOrEqual(DEFAULT_BUDGET.maxInputTokens);
    expect(a.report.omitted).toBeGreaterThan(0);
    // One long PDF cannot crowd out the rest: pieces beyond the per-file cap come after every other passage.
    const idx = a.body.passages.map((p, i) => (p.ref.fileId === "pdf-1" && p.kind === "pdf" ? i : -1)).filter((i) => i >= 0);
    const lastOther = Math.max(...a.body.passages.map((p, i) => (p.kind === "pdf" ? -1 : i)));
    expect(idx.length).toBeGreaterThan(MAX_PDF_PIECES_PER_FILE);
    expect(idx[MAX_PDF_PIECES_PER_FILE]).toBeGreaterThan(lastOther);
    expect(a.body.passages.some((p) => p.ref.evidenceId === "ev-1")).toBe(true);
  });

  it("project scope includes the other documents of the same project only", async () => {
    const r = await buildResearchContext(req({ scope: "project", question: "tokenisation budgets" }));
    expect(r.body.passages.some((p) => p.ref.documentId === "d2")).toBe(true);
    expect(r.body.passages.some((p) => p.ref.documentId === "other")).toBe(false);
  });
});

describe("stored context report (B-D7)", () => {
  it("a message with the report is accepted, fits the 64 KB limit with 40 passages, and old messages stay valid", async () => {
    const store = createMemoryConversationStore();
    const c = await store.createConversation({ projectId: "p1", documentId: "d1" });
    const big = await buildResearchContext(req());
    const sent = Array.from({ length: 40 }, (_, i) => ({ marker: `P${i + 1}`, kind: "pdf" as const, label: "x".repeat(300), ref: { sourceId: "S1", fileId: "pdf-1", page: i + 1 }, quote: "q".repeat(QUOTE_SNAPSHOT_CHARS) }));
    const msg: StoredMessage = { id: "m1", role: "assistant", text: "a", citations: [], status: "complete", createdAt: 1, origin: "ai", context: { passages: 40, omitted: 0, report: { ...big.report, sent } } };
    await expect(store.appendMessage(c.id, msg)).resolves.toBeUndefined();
    await expect(store.appendMessage(c.id, { id: "m2", role: "assistant", text: "a", citations: [], status: "complete", createdAt: 1, context: { passages: 1, omitted: 0 } })).resolves.toBeUndefined();
  });

  it("rejects a malformed report or origin", async () => {
    const store = createMemoryConversationStore();
    const c = await store.createConversation({ projectId: "p1" });
    const base = { id: "x", role: "assistant" as const, text: "a", citations: [], status: "complete" as const, createdAt: 1 };
    await expect(store.appendMessage(c.id, { ...base, origin: "robot" } as unknown as StoredMessage)).rejects.toThrow();
    await expect(store.appendMessage(c.id, { ...base, id: "y", context: { passages: 1, omitted: 0, report: { sent: [{ marker: "P1" }] } } } as unknown as StoredMessage)).rejects.toThrow();
  });
});
