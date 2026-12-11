import { describe, expect, it } from "vitest";
import { MAX_SYNTHESIS_FOCUS } from "../lib/ai/conversation";
import { DISCLAIMER } from "../lib/ai/grounding/display";
import type { ResearchSnapshot } from "../lib/ai/retrieval/collect";
import { selectionKey, sentPassages, synthesisContext, synthesisLocalReplyText, synthesisReport, usableSourceCount } from "../lib/ai/synthesis/context";
import { synthesisPlainText } from "../lib/ai/synthesis/export";
import { projectSourceOptions, selectForSynthesis, synthesisQuestion } from "../lib/ai/synthesis/select";
import type { StoredMessage } from "../lib/ai/conversation";
import type { Evidence } from "../lib/types";
import { att, project, src, T0 } from "./helpers";

/** M4-D S5: pure parts of the hook and UI: context for the turn runner, the pre-send comparison, local reply, plain-text export. */

const ev = (id: string, sourceId: string, excerpt: string, over: Partial<Evidence> = {}): Evidence => ({ id, sourceId, type: "finding", excerpt, notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0, ...over });
const ws = (over: Partial<ResearchSnapshot> = {}): ResearchSnapshot => ({
  projects: [project("p1", { d1: "<p>Draft.</p>", d2: "<p>Other doc.</p>" }), project("p2", { o: "<p>x</p>" })],
  activeDocId: "d1",
  sources: [src("S1", { title: "Alpha", authors: [{ given: "A", family: "Alpha" }] }), src("S2", { title: "Beta", authors: [{ given: "B", family: "Beta" }] }), src("S3", { title: "Gamma", authors: [{ given: "G", family: "Gamma" }] }), src("SX", { title: "Outside" })],
  attachments: [att("d1", "S1"), att("d2", "S2"), att("d2", "S3"), att("o", "SX")],
  evidence: [ev("e1", "S1", "Alpha finding."), ev("e2", "S2", "Beta finding."), ev("e3", "S3", "Gamma finding.")],
  evidenceLinks: [],
  files: [],
  readPages: async () => undefined,
  ...over,
});
const select = async (ids: string[], snapshot = ws(), focus?: string) => {
  const r = await selectForSynthesis({ snapshot, pdfLibrary: "ready", sourceIds: ids, focus });
  if (!r.ok) throw new Error(r.reason);
  return r;
};

describe("question template (plan 9.3)", () => {
  it("is fixed text, never empty, with the focus capped", () => {
    expect(synthesisQuestion(3)).toBe("Synthesize the passages from 3 sources.");
    expect(synthesisQuestion(2, "  effects   on size ")).toBe("Synthesize the passages from 2 sources. Focus: effects on size");
    expect(synthesisQuestion(1)).toBe("Synthesize the passages from 1 source.");
    expect(synthesisQuestion(2, "x".repeat(900)).length).toBeLessThanOrEqual(`Synthesize the passages from 2 sources. Focus: `.length + MAX_SYNTHESIS_FOCUS);
  });
  it("is the request question", async () => {
    expect((await select(["S1", "S2"], ws(), "size")).body.question).toBe("Synthesize the passages from 2 sources. Focus: size");
  });
});

describe("context for the turn runner", () => {
  it("builds the stored report from what was sent, with fingerprints and snapshots, and never the whole record", async () => {
    const sel = await select(["S1", "S2"]);
    const ctx = synthesisContext(sel, "ready");
    expect(ctx.nothingToSend).toBe(false);
    expect(ctx.body).toBe(sel.body);
    expect(ctx.report.scope).toBe("project");
    expect(ctx.report.sent).toHaveLength(sel.body.passages.length);
    expect(ctx.report.sent.map((p) => p.marker)).toEqual(sel.body.passages.map((_, i) => `P${i + 1}`));
    expect(ctx.report.sent.every((p) => p.fp && p.quote)).toBe(true);
    expect(ctx.report).toMatchObject({ promptVersion: 1, historyTurns: 0, anchors: 0, projectId: "p1", documentId: "d1", researchMatched: true });
    expect(ctx.report.retrievalNote?.sourcesSelected).toBe(2);
    expect(sentPassages(sel)).toEqual(ctx.report.sent);
  });
  it("S-AC16 client-only fields stay out of the request body", async () => {
    const json = JSON.stringify((await select(["S1", "S2"])).body);
    for (const k of ["fp", "fieldFp", "sourceTitle", "fileHash", "quote", "projectId"]) expect(json).not.toContain(`"${k}"`);
  });
  it("S-AC22 fewer than two usable sources: nothing to send, counts-only local reply", async () => {
    const sel = await select(["S1", "S2"], ws({ evidence: [], sources: [src("S1", { title: "A", authors: [{ given: "A", family: "Alpha" }] }), src("S2", { title: "", authors: [], year: undefined })] }));
    expect(usableSourceCount(sel)).toBeLessThan(2);
    const ctx = synthesisContext(sel, "ready");
    expect(ctx.nothingToSend).toBe(true);
    const text = synthesisLocalReplyText(ctx.report);
    expect(text).toMatch(/did not send/);
    expect(text).toMatch(/fewer than two/);
    expect(text).not.toMatch(/Alpha|Beta/); // no research content, counts only
  });
});

describe("S-AC15 pre-send comparison", () => {
  it("the key is equal for an unchanged project and different when a passage changes", async () => {
    const a = selectionKey(await select(["S1", "S2"]));
    expect(selectionKey(await select(["S1", "S2"]))).toBe(a);
    const changed = ws({ evidence: [ev("e1", "S1", "Alpha finding, edited."), ev("e2", "S2", "Beta finding."), ev("e3", "S3", "Gamma finding.")] });
    expect(selectionKey(await select(["S1", "S2"], changed))).not.toBe(a);
  });
  it("differs when a source is removed, when the selection changes, and when the focus changes", async () => {
    const a = selectionKey(await select(["S1", "S2"]));
    expect(selectionKey(await select(["S1", "S2", "S3"]))).not.toBe(a);
    expect(selectionKey(await select(["S1", "S2"], ws(), "size"))).not.toBe(a);
    const deleted = ws({ sources: ws().sources.map((s) => (s.id === "S2" ? { ...s, deletedAt: 5 } : s)) });
    const r = await selectForSynthesis({ snapshot: deleted, pdfLibrary: "ready", sourceIds: ["S1", "S2"] });
    expect(r.ok && r.ignoredSourceIds).toEqual(["S2"]);
  });
  it("is not affected by the estimate or counts, only the request content", async () => {
    const sel = await select(["S1", "S2"]);
    expect(selectionKey({ ...sel, estimatedInputTokens: 1 })).toBe(selectionKey(sel));
  });
});

describe("picker options (D1)", () => {
  it("lists only this project's live sources, flags those attached to the open document, and disables sources without usable text", async () => {
    const snap = ws({ sources: [...ws().sources, src("S4", { title: "", authors: [], year: undefined })], attachments: [...ws().attachments, att("d1", "S4")], evidence: ws().evidence });
    const o = await projectSourceOptions(snap, "ready");
    expect(o.map((x) => x.id).sort()).toEqual(["S1", "S2", "S3", "S4"]); // SX is in another project
    expect(o.find((x) => x.id === "S1")).toMatchObject({ attached: true, usable: true });
    expect(o.find((x) => x.id === "S2")).toMatchObject({ attached: false, usable: true });
    expect(o.find((x) => x.id === "S4")).toMatchObject({ usable: false, reason: "no_usable_text" });
    expect(o.find((x) => x.id === "SX")).toBeUndefined();
  });
  it("excludes deleted sources", async () => {
    const o = await projectSourceOptions(ws({ sources: ws().sources.map((s) => (s.id === "S3" ? { ...s, deletedAt: 1 } : s)) }), "ready");
    expect(o.find((x) => x.id === "S3")).toBeUndefined();
  });
});

describe("S-AC29 plain-text export", () => {
  const message = (): StoredMessage => ({
    id: "m", role: "assistant", status: "complete", createdAt: 1,
    text: "Both agree .\n\nOne reports A . Another reports B .\n\nThis may matter .",
    citations: [
      { marker: "P1", kind: "evidence", ref: { sourceId: "S1" }, label: "Alpha (2020)", at: 10, quote: "" },
      { marker: "P2", kind: "evidence", ref: { sourceId: "S2" }, label: "Beta (2020)", at: 11, quote: "" },
    ],
    statements: [
      { from: 0, to: 12, cls: "cited", markers: ["P1", "P2"], sentences: 1 },
      { from: 14, to: 29, cls: "cited", markers: ["P1"], sentences: 1 },
      { from: 30, to: 49, cls: "cited", markers: ["P2"], sentences: 1 },
      { from: 51, to: 68, cls: "interpretation", markers: [], sentences: 1 },
    ],
    sections: [{ id: "common", title: "Common findings", at: 0 }, { id: "differences", title: "Differences and conflicts", at: 14 }, { id: "interpretation", title: "Interpretation (AI)", at: 51 }],
    synthesis: { v: 1, sourceIds: ["S1", "S2"] },
    context: { passages: 2, omitted: 0, report: { scope: "project", sent: [{ marker: "P1", kind: "evidence", label: "Alpha (2020)", ref: { sourceId: "S1" }, quote: "q" }, { marker: "P2", kind: "evidence", label: "Beta (2020)", ref: { sourceId: "S2" }, quote: "q" }], omitted: 0, anchors: 0, historyTurns: 0, selectionShortened: false, emptyDocument: false, researchMatched: true, pdfLibrary: "ready", estimatedInputTokens: 1, skipped: { pdfsWithoutText: 0, pdfsOfDeletedSources: 0, evidenceOfMissingSources: 0, deletedSources: 0, pdfsNotSearched: 0, outsideProject: { sources: 0, evidence: 0, files: 0 }, duplicates: 0 } } },
  });
  const text = synthesisPlainText(message());
  it("has the banner, sections with their statements and cited labels, the source list and the disclaimer", () => {
    expect(text.startsWith("Synthesis by AI from 2 passages of 2 sources.")).toBe(true);
    expect(text).toContain("Common findings\nBoth agree . (Alpha (2020); Beta (2020))");
    expect(text).toContain("Differences and conflicts\nScholara has not checked whether these passages conflict.");
    expect(text).toContain("One reports A . (Alpha (2020))\nAnother reports B . (Beta (2020))");
    expect(text).toContain("Interpretation (AI)\nThis may matter .");
    expect(text).toContain("Sources cited\n- Alpha (2020)\n- Beta (2020)");
    expect(text.trimEnd().endsWith(DISCLAIMER)).toBe(true);
  });
  it("contains no claim-level words outside the negated disclaimer", () => {
    expect(text.replace(DISCLAIMER, "")).not.toMatch(/verified|fact-checked|accurate|\bcorrect\b|confirmed|\bsupported\b|\bsupports\b|\bproves?\b/i);
  });
  it("is pure and deterministic, and works without sections", () => {
    expect(synthesisPlainText(message())).toBe(text);
    const plain = { ...message(), sections: undefined };
    const t = synthesisPlainText(plain);
    expect(t).toContain("Both agree . (Alpha (2020); Beta (2020))");
    expect(t).not.toContain("Common findings");
  });
});

describe("report shape", () => {
  it("has the same keys as a chat report plus nothing client-private in the request", async () => {
    const sel = await select(["S1", "S2"]);
    const r = synthesisReport(sel, "ready");
    for (const k of ["scope", "sent", "omitted", "anchors", "historyTurns", "selectionShortened", "emptyDocument", "researchMatched", "pdfLibrary", "estimatedInputTokens", "skipped", "promptVersion"]) expect(r).toHaveProperty(k);
  });
});
