import { describe, expect, it } from "vitest";
import { estimateTokens } from "../lib/ai/budget";
import { packContext, promptOverheadTokens, PROMPT_OVERHEAD_TOKENS, retrievalNoteTokens, RETRIEVAL_NOTE_TOKENS } from "../lib/ai/context";
import { retrievalNoteText, RETRIEVAL_NOTE_RESERVE_CHARS, SYNTHESIS_NOTE_RESERVE_CHARS, SYNTHESIS_PROMPT_RESERVE_TOKENS } from "../lib/ai/prompt";
import type { ResearchSnapshot } from "../lib/ai/retrieval/collect";
import { parseChatBody } from "../lib/ai/server/validate";
import { DEFAULT_BUDGET } from "../lib/ai/budget";
import { MAX_SYNTHESIS_SOURCES, regroupBySource, roundRobin, selectForSynthesis, SYNTHESIS_CLASSES } from "../lib/ai/synthesis/select";
import type { Evidence, PdfFile } from "../lib/types";
import { att, project, src, T0 } from "./helpers";

/** M4-D S1: synthesis evidence selection. Pure: no key, no network. */

const ev = (id: string, sourceId: string, excerpt: string, over: Partial<Evidence> = {}): Evidence => ({ id, sourceId, type: "quotation", excerpt, notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0, ...over });
const pdf = (id: string, sourceId: string): PdfFile => ({ id, sourceId, filename: `${id}.pdf`, size: 1, hash: id, pageCount: 1, importedAt: T0, extraction: { status: "done", updatedAt: T0 } });

function ws(over: Partial<ResearchSnapshot> = {}): ResearchSnapshot {
  return {
    projects: [project("p1", { d1: "<p>My draft about attention models.</p>" }), project("p2", { other: "<p>Other.</p>" })],
    activeDocId: "d1",
    sources: [src("S1", { title: "Alpha", abstract: "Alpha abstract." }), src("S2", { title: "Beta" }), src("S3", { title: "Gamma" }), src("SX", { title: "Outside" }), src("SD", { title: "Deleted", deletedAt: 5 })],
    attachments: [att("d1", "S1"), att("d1", "S2"), att("d1", "S3"), att("d1", "SD"), att("other", "SX")],
    evidence: [
      ev("e1", "S1", "Alpha finding one.", { type: "finding", createdAt: T0 + 1 }),
      ev("e2", "S1", "Alpha finding two.", { type: "finding", createdAt: T0 + 2 }),
      ev("e3", "S1", "Alpha quote.", { type: "quotation" }),
      ev("e4", "S1", "Alpha extra finding.", { type: "finding", createdAt: T0 + 3 }),
      ev("e5", "S2", "Beta note excerpt.", { type: "note" }),
      ev("ex", "SX", "Outside evidence.", { type: "finding" }),
    ],
    evidenceLinks: [],
    files: [pdf("f3", "S3")],
    readPages: async (id) => (id === "f3" ? ["Gamma pdf page text about attention."] : undefined),
    ...over,
  };
}
const run = (ids: string[], over: Partial<Parameters<typeof selectForSynthesis>[0]> = {}) => selectForSynthesis({ snapshot: ws(), pdfLibrary: "ready", sourceIds: ids, ...over });
const ok = async (ids: string[], over = {}) => {
  const r = await run(ids, over);
  if (!r.ok) throw new Error(`unexpected ${r.reason}`);
  return r;
};

describe("selection limits", () => {
  it("needs 2 to 8 distinct sources", async () => {
    expect(await run(["S1"])).toMatchObject({ ok: false, reason: "too_few_sources" });
    expect(await run(["S1", "S1"])).toMatchObject({ ok: false, reason: "too_few_sources" });
    expect(await run(Array.from({ length: 9 }, (_, i) => `S${i}`))).toMatchObject({ ok: false, reason: "too_many_sources" });
    expect(MAX_SYNTHESIS_SOURCES).toBe(8);
  });
});

describe("S-AC1 boundary and eligibility", () => {
  it("never sends a passage of an unselected, deleted or other-project source", async () => {
    const r = await ok(["S1", "S2", "SX", "SD"]);
    expect(r.ignoredSourceIds.sort()).toEqual(["SD", "SX"]);
    for (const p of r.body.passages) expect(["S1", "S2"]).toContain(p.ref.sourceId);
    expect(r.body.task).toBe("synthesis");
    expect(r.body.scope).toBe("project");
    expect(r.body.history).toEqual([]);
  });
  it("S-AC4 sends only source text and captured records", async () => {
    const r = await ok(["S1", "S2", "S3"]);
    for (const p of r.body.passages) expect(SYNTHESIS_CLASSES.has(p.cls!)).toBe(true);
    expect(r.body.passages.some((p) => p.kind === "draft" || p.kind === "selection" || p.kind === "note")).toBe(false);
    // S2's only evidence is the user's own note (excluded); it still has its source details, so it is not "without text".
    expect(r.sources.find((s) => s.sourceId === "S2")).toMatchObject({ eligible: 1 });
    expect(r.body.passages.some((p) => p.text.includes("Beta note excerpt"))).toBe(false);
  });
});

describe("order, cap and fairness", () => {
  it("caps each source at 3 and puts captured findings first, newest first", async () => {
    const r = await ok(["S1", "S2"]);
    const s1 = r.body.passages.filter((p) => p.ref.sourceId === "S1");
    expect(s1).toHaveLength(3);
    expect(s1.map((p) => p.text)).toEqual(["Alpha extra finding.", "Alpha finding two.", "Alpha finding one."]);
  });
  it("S-AC2 is deterministic", async () => {
    expect(JSON.stringify((await ok(["S1", "S2", "S3"])).body)).toBe(JSON.stringify((await ok(["S1", "S2", "S3"])).body));
  });
  it("S-AC3 gives every source a first passage before any gets a second", async () => {
    const big = "word ".repeat(220).trim();
    const evidence = ["S1", "S2", "S3"].flatMap((s) => [1, 2, 3].map((n) => ev(`${s}-${n}`, s, `${big} ${s}${n}.`, { type: "finding", createdAt: T0 + n })));
    const snapshot = ws({ evidence, files: [] });
    const r = await selectForSynthesis({ snapshot, pdfLibrary: "ready", sourceIds: ["S1", "S2", "S3"], budget: { maxInputTokens: 3000, maxCompletionTokens: 1500 } });
    if (!r.ok) throw new Error();
    const counts = ["S1", "S2", "S3"].map((id) => r.sources.find((s) => s.sourceId === id)!.included);
    expect(Math.min(...counts)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
    expect(r.estimatedInputTokens).toBeLessThanOrEqual(3000);
  });
  it("reports a source that fits nothing instead of dropping it silently", async () => {
    const big = "word ".repeat(900).trim();
    const snapshot = ws({ evidence: [ev("b1", "S1", big.slice(0, 1190), { type: "finding" })], files: [] });
    const r = await selectForSynthesis({ snapshot, pdfLibrary: "ready", sourceIds: ["S1", "S2"], budget: { maxInputTokens: 1000, maxCompletionTokens: 1500 } });
    if (!r.ok) throw new Error();
    expect(r.counts.sourcesOmittedForBudget + r.counts.sourcesWithoutText + r.sources.filter((s) => s.included > 0).length).toBe(r.counts.sourcesSelected);
  });
  it("PDF text is used without a focus only when the source has no captured evidence", async () => {
    const r = await ok(["S1", "S3"]);
    expect(r.body.passages.filter((p) => p.ref.sourceId === "S3").some((p) => p.kind === "pdf")).toBe(true);
    expect(r.body.passages.filter((p) => p.ref.sourceId === "S1").some((p) => p.kind === "pdf")).toBe(false);
  });
  it("a focus orders passages but never removes a source's usable text", async () => {
    const r = await ok(["S1", "S2", "S3"], { focus: "zzzzqqqq nothing matches this" });
    for (const id of ["S1", "S2", "S3"]) expect(r.sources.find((s) => s.sourceId === id)!.included).toBeGreaterThan(0);
    expect(r.counts.sourcesWithoutText).toBe(0);
  });
  it("a focus ranks inside each source", async () => {
    const r = await ok(["S1", "S2"], { focus: "quote" });
    expect(r.body.question).toBe("Synthesize the passages from 2 sources. Focus: quote");
    expect(r.body.passages.filter((p) => p.ref.sourceId === "S1")[0].text).toBe("Alpha quote.");
  });
});

describe("regrouping (C6)", () => {
  it("round-robin interleaves, regroup makes markers run source by source", () => {
    expect(roundRobin([["a1", "a2"], ["b1"], ["c1", "c2"]])).toEqual(["a1", "b1", "c1", "a2", "c2"]);
    const items = ["a1", "b1", "c1", "a2", "c2"].map((t) => ({ t, ref: { sourceId: t[0] } }));
    expect(regroupBySource(items).map((x) => x.t)).toEqual(["a1", "a2", "b1", "c1", "c2"]);
  });
  it("sent passages are contiguous per source", async () => {
    const r = await ok(["S1", "S2", "S3"]);
    const ids = r.body.passages.map((p) => p.ref.sourceId);
    const seen: string[] = [];
    for (const id of ids) if (seen[seen.length - 1] !== id) seen.push(id!);
    expect(new Set(seen).size).toBe(seen.length);
    expect(r.candidates.map((c) => c.text)).toEqual(r.body.passages.map((p) => p.text));
  });
});

describe("budget, note and overhead", () => {
  it("chat overhead values are unchanged; synthesis reserves its own", () => {
    expect(promptOverheadTokens()).toBe(PROMPT_OVERHEAD_TOKENS);
    expect(promptOverheadTokens("chat")).toBe(PROMPT_OVERHEAD_TOKENS);
    expect(retrievalNoteTokens()).toBe(RETRIEVAL_NOTE_TOKENS);
    expect(RETRIEVAL_NOTE_RESERVE_CHARS).toBe(200);
    expect(promptOverheadTokens("synthesis")).toBe(SYNTHESIS_PROMPT_RESERVE_TOKENS + 40);
    expect(retrievalNoteTokens("synthesis")).toBeGreaterThan(RETRIEVAL_NOTE_TOKENS);
  });
  it("packContext without a task is the chat packing", () => {
    const p = packContext({ question: "q", scope: "project", ranked: [] });
    expect(p.estimatedInputTokens).toBe(PROMPT_OVERHEAD_TOKENS + RETRIEVAL_NOTE_TOKENS + estimateTokens("q"));
    expect(p.body.task).toBe("chat");
  });
  it("estimate stays within the input budget", async () => {
    const r = await ok(["S1", "S2", "S3"]);
    expect(r.estimatedInputTokens).toBeLessThanOrEqual(DEFAULT_BUDGET.maxInputTokens);
  });
  it("fixed note sentences, within the synthesis reserve", () => {
    expect(retrievalNoteText({ sourcesSelected: 6, sourcesWithoutText: 2 })).toBe("2 of the 6 selected sources contributed no passage.");
    expect(retrievalNoteText({ sourcesWithoutText: 1 })).toBe("1 selected source contributed no passage.");
    expect(retrievalNoteText({ sourcesOmittedForBudget: 2 })).toContain("2 selected sources did not fit");
    expect(retrievalNoteText({ sourcesSelected: 5 })).toBe("");
    const longest = retrievalNoteText({ noResearchMatched: true, omitted: 99999, pdfsWithoutText: 99999, sourcesSelected: 8, sourcesWithoutText: 8, sourcesOmittedForBudget: 8 });
    expect(longest.length).toBeLessThanOrEqual(SYNTHESIS_NOTE_RESERVE_CHARS);
    // Chat notes are unchanged and still fit the chat reserve.
    expect(retrievalNoteText({ noResearchMatched: true, omitted: 99999, pdfsWithoutText: 99999 }).length).toBeLessThanOrEqual(RETRIEVAL_NOTE_RESERVE_CHARS);
  });
  it("the server accepts the counts and drops anything else", () => {
    const r = selectBody();
    const parsed = parseChatBody({ ...r, retrieval: { sourcesSelected: 3, sourcesWithoutText: 1, sourcesOmittedForBudget: 1, text: "leak", sourcesBad: -1 } }, DEFAULT_BUDGET);
    expect(parsed.ok && parsed.body.retrieval).toEqual({ sourcesSelected: 3, sourcesWithoutText: 1, sourcesOmittedForBudget: 1 });
  });
  it("the request body passes the server validator", async () => {
    const r = await ok(["S1", "S2", "S3"]);
    const parsed = parseChatBody(JSON.parse(JSON.stringify(r.body)), DEFAULT_BUDGET);
    expect(parsed.ok).toBe(true);
    expect(parsed.ok && parsed.body.task).toBe("synthesis");
  });
  it("S-AC16 client-only fields never enter the body", async () => {
    const r = await ok(["S1", "S3"]);
    const json = JSON.stringify(r.body);
    for (const k of ["sourceTitle", "fileHash", "\"field\"", "\"fp\""]) expect(json).not.toContain(k);
  });
});

function selectBody() {
  return { question: "q", scope: "project", history: [], passages: [] };
}
