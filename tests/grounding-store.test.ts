import { describe, expect, it } from "vitest";
import { endAnswer, initialAnswer, reduceAnswer, sending, toStoredMessage } from "../lib/ai/client/chat-state";
import { PASSAGE_SNAPSHOT_CHARS, QUOTE_SNAPSHOT_CHARS, SCHEMA_VERSION, validConversation, type ContextReport, type StoredMessage, type StoredPassage } from "../lib/ai/conversation";
import { fingerprint } from "../lib/ai/grounding/fingerprint";
import { buildResearchContext } from "../lib/ai/research-context";
import type { ResearchSnapshot } from "../lib/ai/retrieval/collect";
import type { AiEvent } from "../lib/ai/types";
import type { Evidence } from "../lib/types";
import { att, cite, project, src, T0 } from "./helpers";
import { M4B_ANSWER, m4bValidConversation } from "./m4b-frozen";

/** Phase C3: stored shapes, compatibility in both directions (C-D9), size, idempotence, client-only fingerprints. */

const conv = (messages: unknown[]): unknown => ({ id: "c1", schemaVersion: SCHEMA_VERSION, projectId: "p1", title: "t", createdAt: 1, updatedAt: 1, messages });
const report = (sent: StoredPassage[]): ContextReport => ({
  scope: "document", sent, omitted: 0, anchors: 0, historyTurns: 0, selectionShortened: false, emptyDocument: false, researchMatched: true, pdfLibrary: "ready", estimatedInputTokens: 1,
  skipped: { pdfsWithoutText: 0, pdfsOfDeletedSources: 0, evidenceOfMissingSources: 0, deletedSources: 0, pdfsNotSearched: 0, outsideProject: { sources: 0, evidence: 0, files: 0 }, duplicates: 0 },
  promptVersion: 2, retrievalNote: { omitted: 2 },
});
const sentP = (n: number, text: string): StoredPassage => ({
  marker: `P${n}`, kind: "evidence", cls: "source_quotation", label: `L${n}`, ref: { sourceId: `S${n}`, evidenceId: `e${n}` }, quote: text.slice(0, QUOTE_SNAPSHOT_CHARS), passage: text.slice(0, PASSAGE_SNAPSHOT_CHARS), fp: fingerprint(text), fieldFp: fingerprint(text), sourceTitle: `Title ${n}`,
});

function answer(sent: StoredPassage[], events: AiEvent[]): StoredMessage {
  let s = sending(initialAnswer());
  for (const e of events) s = reduceAnswer(s, e, sent);
  return toStoredMessage(endAnswer(s, false), { id: "m1", createdAt: 5, report: report(sent) });
}
const ev = (sent: StoredPassage[]): AiEvent[] => [
  { type: "start", requestId: "r", model: "m", passages: sent.length, omitted: 0, promptVersion: 2 },
  { type: "text", text: "Claim one " },
  { type: "citation", seq: 1, marker: "P1", from: 0, at: 10, kind: "evidence", ref: { ...sent[0].ref }, label: sent[0].label },
  { type: "text", text: ". Claim two " },
  { type: "citation", seq: 2, marker: "P1", from: 12, at: 22, kind: "evidence", ref: { ...sent[0].ref }, label: sent[0].label },
  { type: "statement", seq: 3, from: 0, to: 10, cls: "cited", markers: ["P1"], sentences: 1 },
  { type: "statement", seq: 4, from: 12, to: 22, cls: "cited", markers: ["P1"], sentences: 1, checks: [{ code: "quote_not_found", text: "x y z w" }] },
  { type: "done", finish: "stop", usage: { inputTokens: 1, outputTokens: 1, estimated: false } },
];

describe("compatibility both ways (C-D9, AC9)", () => {
  it("a message recorded by M4-B is accepted by the current validators, and renders with no statements", () => {
    expect(m4bValidConversation(conv([M4B_ANSWER]))).toBe(true);
    expect(validConversation(conv([M4B_ANSWER]))).toBe(true);
  });
  it("a message written by M4-C is still accepted by the frozen M4-B validators", () => {
    const sent = [sentP(1, "The treatment was effective in most patients.")];
    const m = answer(sent, ev(sent));
    expect(m.statements).toHaveLength(2);
    expect(m.citations[0].passage).toBeDefined();
    expect(m.citations[1].passage).toBeUndefined(); // the longer snapshot is kept on the first citation of a marker only
    expect(m4bValidConversation(conv([m]))).toBe(true);
    expect(validConversation(conv([m]))).toBe(true);
    expect(m.context?.report?.sent.every((p) => p.passage === undefined)).toBe(true);
  });
  it("new fields are strict when present: a wrong type or an unknown class rejects, absence is fine", () => {
    const sent = [sentP(1, "text")];
    const good = answer(sent, ev(sent)) as unknown as Record<string, unknown>;
    type Loose = { citations: Record<string, unknown>[]; statements?: { cls: unknown; checks: Record<string, unknown>[] }[]; context: { report: Record<string, unknown> } } & Record<string, unknown>;
    const bad = (patch: (m: Loose) => void) => {
      const m = structuredClone(good) as unknown as Loose;
      patch(m);
      return validConversation(conv([m]));
    };
    expect(bad(() => {})).toBe(true);
    expect(bad((m) => (m.citations[0].cls = "verified_quotation"))).toBe(false);
    expect(bad((m) => (m.citations[0].fp = 12))).toBe(false);
    expect(bad((m) => (m.citations[0].passage = "x".repeat(PASSAGE_SNAPSHOT_CHARS + 1)))).toBe(false);
    expect(bad((m) => (m.statements![0].cls = "supported"))).toBe(false);
    expect(bad((m) => (m.statements![1].checks[0].code = "verified"))).toBe(false);
    expect(bad((m) => (m.context.report.retrievalNote = { omitted: -1 }))).toBe(false);
    expect(bad((m) => (m.citations[0].quote = "x".repeat(QUOTE_SNAPSHOT_CHARS + 1)))).toBe(false);
    expect(bad((m) => delete m.statements)).toBe(true);
  });
  it("worst case stays under the 64 KB message cap: 40 sent passages, 40 statements, 12 checks each", () => {
    const long = "The treatment was effective in most patients. ".repeat(40);
    const sent = Array.from({ length: 40 }, (_, i) => sentP(i + 1, long));
    const events: AiEvent[] = [{ type: "start", requestId: "r", model: "m", passages: 40, omitted: 0 }];
    let n = 0;
    for (let i = 0; i < 40; i++) {
      events.push({ type: "text", text: "Sentence " + i + ". " });
      events.push({ type: "citation", seq: ++n, marker: `P${i + 1}`, from: i * 12, at: i * 12 + 10, kind: "evidence", ref: { ...sent[i].ref }, label: sent[i].label });
      events.push({ type: "statement", seq: ++n, from: i * 12, to: i * 12 + 10, cls: "cited", markers: [`P${i + 1}`], sentences: 1, checks: Array.from({ length: 12 }, () => ({ code: "figure_not_found" as const, text: "123456" })) });
    }
    events.push({ type: "done", finish: "stop", usage: { inputTokens: 1, outputTokens: 1, estimated: false } });
    const m = answer(sent, events);
    const bytes = new TextEncoder().encode(JSON.stringify(m)).length;
    expect(bytes).toBeLessThan(64 * 1024 + 1);
  });
});

describe("reducer: idempotence and the trust boundary", () => {
  it("replayed or duplicated events with a seq are ignored", () => {
    const sent = [sentP(1, "text")];
    let s = sending(initialAnswer());
    for (const e of [...ev(sent).slice(0, 7), ...ev(sent).slice(2, 7)]) s = reduceAnswer(s, e, sent);
    expect(s.citations).toHaveLength(2);
    expect(s.statements).toHaveLength(2);
  });
  it("class and fingerprints come from the sent snapshot, never from a server event", () => {
    const sent = [sentP(1, "The real text")];
    const forged = { type: "citation", seq: 1, marker: "P1", from: 0, at: 3, kind: "evidence", ref: { ...sent[0].ref }, label: sent[0].label, cls: "user_note", fp: "deadbeef" } as unknown as AiEvent;
    const s = reduceAnswer(sending(initialAnswer()), { type: "start", requestId: "r", model: "m", passages: 1, omitted: 0 }, sent);
    const c = reduceAnswer(s, forged, sent).citations[0];
    expect(c.cls).toBe("source_quotation");
    expect(c.fp).toBe(fingerprint("The real text"));
  });
  it("a passage-count mismatch drops class, fingerprints and the snapshot", () => {
    const sent = [sentP(1, "text")];
    let s = reduceAnswer(sending(initialAnswer()), { type: "start", requestId: "r", model: "m", passages: 5, omitted: 0 }, sent);
    s = reduceAnswer(s, ev(sent)[2], sent);
    expect(s.citations[0].quote).toBe("");
    expect(s.citations[0].fp).toBeUndefined();
    expect(s.mismatch).toBe(true);
  });
});

describe("the context builder: class, fingerprints, retrieval note, project boundary (AC6, AC15)", () => {
  const evidence: Evidence[] = [
    { id: "ev-1", sourceId: "S1", type: "note", excerpt: "My reading of the paper in my own words.", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 },
    { id: "ev-2", sourceId: "S1", type: "quotation", excerpt: "Attention is all you need for translation.", notes: "A margin note about attention.", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 },
  ];
  const snap = (): ResearchSnapshot => ({
    projects: [project("p1", { d1: `<p>Attention study ${cite("S1")}.</p>` })],
    activeDocId: "d1",
    sources: [src("S1", { title: "Attention", authors: [{ family: "Vaswani" }], year: 2017 })],
    attachments: [att("d1", "S1")],
    evidence,
    evidenceLinks: [],
    files: [],
    readPages: async () => undefined,
  });
  it("an Evidence.type = note excerpt is sent as the user's note, never as research; classes follow the record", async () => {
    const ctx = await buildResearchContext({ question: "attention paper reading", scope: "document", snapshot: snap(), pdfLibrary: "ready" });
    const byText = (t: string) => ctx.body.passages.find((p) => p.text.includes(t))!;
    expect(byText("My reading of the paper").kind).toBe("note");
    expect(byText("My reading of the paper").cls).toBe("user_note");
    expect(byText("Attention is all you need").cls).toBe("source_quotation");
    expect(byText("A margin note").cls).toBe("user_note");
    expect(ctx.body.passages.filter((p) => p.kind === "draft").every((p) => p.cls === "user_draft")).toBe(true);
  });
  it("fingerprints exist in the stored report and NEVER in the request body", async () => {
    const ctx = await buildResearchContext({ question: "attention paper", scope: "document", snapshot: snap(), pdfLibrary: "ready" });
    expect(ctx.report.sent.every((p) => !!p.fp)).toBe(true);
    expect(ctx.report.sent.find((p) => p.cls === "source_quotation")?.sourceTitle).toBe("Attention");
    const wire = JSON.stringify(ctx.body);
    expect(wire).not.toMatch(/fieldFp|"fp"|fileHash|sourceTitle/);
    for (const p of ctx.report.sent) expect(wire).not.toContain(p.fp!);
    expect(ctx.report.promptVersion).toBe(2);
  });
  it("the retrieval note holds counts only, and says when no research matched", async () => {
    const none = await buildResearchContext({ question: "zzz qqq", scope: "document", snapshot: { ...snap(), evidence: [], sources: [], attachments: [] }, pdfLibrary: "ready" });
    expect(none.body.retrieval).toEqual({ noResearchMatched: true });
    expect(none.report.retrievalNote).toEqual({ noResearchMatched: true });
    const some = await buildResearchContext({ question: "attention paper", scope: "document", snapshot: snap(), pdfLibrary: "ready" });
    expect(some.body.retrieval?.noResearchMatched).toBeUndefined();
  });
});
