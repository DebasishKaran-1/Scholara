import { describe, expect, it } from "vitest";
import { endAnswer, initialAnswer, reduceAnswer, sending, toStoredMessage } from "../lib/ai/client/chat-state";
import {
  createMemoryConversationStore,
  DEFAULT_LIMITS,
  MAX_SECTIONS_STORED,
  MAX_SYNTHESIS_FOCUS,
  PASSAGE_SNAPSHOT_CHARS,
  QUOTE_SNAPSHOT_CHARS,
  SCHEMA_VERSION,
  type ContextReport,
  type StoredMessage,
  type StoredPassage,
  validConversation,
} from "../lib/ai/conversation";
import { fingerprint } from "../lib/ai/grounding/fingerprint";
import type { AiEvent, SectionId } from "../lib/ai/types";
import { M4B_ANSWER, m4bValidConversation } from "./m4b-frozen";
import { M4C_ANSWER, m4cValidConversation } from "./m4c-frozen";

/** M4-D S3: client state and storage for synthesis sections. Pure; no network. */

const conv = (messages: unknown[]) => ({ id: "c1", schemaVersion: SCHEMA_VERSION, projectId: "p1", title: "t", createdAt: 1, updatedAt: 1, messages });
const report = (sent: StoredPassage[]): ContextReport => ({
  scope: "project", sent, omitted: 0, anchors: 0, historyTurns: 0, selectionShortened: false, emptyDocument: false, researchMatched: true, pdfLibrary: "ready", estimatedInputTokens: 1,
  skipped: { pdfsWithoutText: 0, pdfsOfDeletedSources: 0, evidenceOfMissingSources: 0, deletedSources: 0, pdfsNotSearched: 0, outsideProject: { sources: 0, evidence: 0, files: 0 }, duplicates: 0 },
  promptVersion: 1, retrievalNote: { sourcesSelected: 3, sourcesWithoutText: 1 },
});
const sentP = (n: number, text: string, src = n): StoredPassage => ({
  marker: `P${n}`, kind: "evidence", cls: "captured_finding", label: `Author${src} (200${src}), p. ${n}`, ref: { sourceId: `S${src}`, evidenceId: `e${n}` }, quote: text.slice(0, QUOTE_SNAPSHOT_CHARS), passage: text.slice(0, PASSAGE_SNAPSHOT_CHARS), fp: fingerprint(text), fieldFp: fingerprint(text), sourceTitle: `Title of source ${src}`, fileHash: "h".repeat(64),
});
const section = (seq: number, id: SectionId, title: string, at: number): AiEvent => ({ type: "section", seq, id, title, at });
const SYNTH = { v: 1 as const, sourceIds: ["S1", "S2"], focus: "attention", promptVersion: 1 };

function run(events: AiEvent[], sent: StoredPassage[], synthesis: typeof SYNTH | null = SYNTH): { state: ReturnType<typeof initialAnswer>; message: StoredMessage } {
  let s = sending(initialAnswer());
  for (const e of events) s = reduceAnswer(s, e, sent);
  s = endAnswer(s, false);
  return { state: s, message: toStoredMessage(s, { id: "m1", createdAt: 5, report: report(sent), ...(synthesis ? { synthesis } : {}) }) };
}
const base = (sent: StoredPassage[]): AiEvent[] => [{ type: "start", requestId: "r", model: "m", passages: sent.length, omitted: 0, promptVersion: 1, task: "synthesis" }];

describe("reducer: sections", () => {
  const sent = [sentP(1, "Alpha result."), sentP(2, "Beta result.", 2)];
  const events = (): AiEvent[] => [
    ...base(sent),
    section(1, "common", "Common findings", 0),
    { type: "text", text: "Both agree .\n" },
    { type: "citation", seq: 2, marker: "P1", from: 0, at: 11, kind: "evidence", ref: { ...sent[0].ref }, label: sent[0].label },
    { type: "text", text: "\n" },
    section(3, "differences", "Differences and conflicts", 13),
    { type: "text", text: "One reports A ." },
    { type: "done", finish: "stop", usage: { inputTokens: 1, outputTokens: 1, estimated: false } },
  ];
  it("keeps sections in order with their offsets and stores them on the message", () => {
    const { state, message } = run(events(), sent);
    expect(state.sections).toEqual([{ id: "common", title: "Common findings", at: 0 }, { id: "differences", title: "Differences and conflicts", at: 13 }]);
    expect(message.sections).toEqual(state.sections);
    expect(message.synthesis).toEqual(SYNTH);
    expect(validConversation(conv([message]))).toBe(true);
  });
  it("is idempotent: replaying every event (same seq) changes nothing", () => {
    const once = run(events(), sent).message;
    const twice = run([...events().slice(0, 3), ...events().slice(0, 3), ...events().slice(3)], sent).message;
    expect(twice.sections).toEqual(once.sections);
    expect(twice.citations).toHaveLength(once.citations.length);
  });
  it("clamps an offset past the text, never goes backwards, shortens a long title, caps the count", () => {
    const evs: AiEvent[] = [...base(sent), { type: "text", text: "abcdef" }, section(1, "common", "C", 999), section(2, "single", "S", 2), section(3, "other", "x".repeat(200), 4)];
    for (let i = 0; i < 20; i++) evs.push(section(4 + i, "other", "Other", 5));
    const { state } = run(evs, sent);
    expect(state.sections[0].at).toBe(6);
    expect(state.sections[1].at).toBeGreaterThanOrEqual(6); // not before the previous section
    expect(state.sections[2].title.length).toBeLessThanOrEqual(60);
    expect(state.sections).toHaveLength(MAX_SECTIONS_STORED);
  });
  it("a chat answer has no sections and no synthesis key (M4-C message shape unchanged)", () => {
    const { message } = run(base(sent).map((e) => (e.type === "start" ? { ...e, task: undefined } : e)).concat([{ type: "text", text: "Plain." }]), sent, null);
    expect("sections" in message).toBe(false);
    expect("synthesis" in message).toBe(false);
  });
});

describe("validators: strict when present, absent is fine", () => {
  const good = (): StoredMessage => ({ ...structuredClone(M4C_ANSWER), id: "m-s", sections: [{ id: "common", title: "Common findings", at: 0 }], synthesis: { ...SYNTH } }) as unknown as StoredMessage;
  const ok = (m: unknown) => validConversation(conv([m]));
  it("accepts a well-formed synthesis message and the messages M4-B and M4-C wrote", () => {
    expect(ok(good())).toBe(true);
    expect(ok(M4C_ANSWER)).toBe(true);
    expect(ok(M4B_ANSWER)).toBe(true);
  });
  const badSections: [string, (m: Record<string, unknown>) => void][] = [
    ["unknown section id", (m) => (m.sections = [{ id: "theme", title: "T", at: 0 }])],
    ["title longer than 60", (m) => (m.sections = [{ id: "other", title: "x".repeat(61), at: 0 }])],
    ["offset beyond the text", (m) => (m.sections = [{ id: "common", title: "T", at: (m.text as string).length + 1 }])],
    ["offsets going backwards", (m) => (m.sections = [{ id: "common", title: "T", at: 5 }, { id: "gaps", title: "G", at: 2 }])],
    ["non-integer offset", (m) => (m.sections = [{ id: "common", title: "T", at: 1.5 }])],
    ["more than 12 sections", (m) => (m.sections = Array.from({ length: 13 }, () => ({ id: "other", title: "O", at: 0 })))],
    ["not an array", (m) => (m.sections = { id: "common" })],
    ["a level field is not required but a wrong title type is rejected", (m) => (m.sections = [{ id: "common", title: 5, at: 0 }])],
  ];
  for (const [name, mut] of badSections)
    it(`rejects sections: ${name}`, () => {
      const m = good() as unknown as Record<string, unknown>;
      mut(m);
      expect(ok(m)).toBe(false);
    });
  const badSynth: [string, (s: Record<string, unknown>) => void][] = [
    ["one source", (s) => (s.sourceIds = ["S1"])],
    ["nine sources", (s) => (s.sourceIds = Array.from({ length: 9 }, (_, i) => `S${i}`))],
    ["duplicate ids", (s) => (s.sourceIds = ["S1", "S1"])],
    ["empty id", (s) => (s.sourceIds = ["S1", ""])],
    ["focus too long", (s) => (s.focus = "x".repeat(MAX_SYNTHESIS_FOCUS + 1))],
    ["focus not a string", (s) => (s.focus = 4)],
    ["wrong version", (s) => (s.v = 2)],
    ["negative prompt version", (s) => (s.promptVersion = -1)],
  ];
  for (const [name, mut] of badSynth)
    it(`rejects synthesis: ${name}`, () => {
      const m = good() as unknown as Record<string, unknown>;
      mut(m.synthesis as Record<string, unknown>);
      expect(ok(m)).toBe(false);
    });
  it("accepts the retrieval-note counts and rejects wrong types", () => {
    const m = good() as unknown as { context: { report: ContextReport } };
    m.context = { passages: 1, omitted: 0, report: report([sentP(1, "x")]) } as never;
    expect(ok(m)).toBe(true);
    (m.context.report.retrievalNote as Record<string, unknown>).sourcesSelected = "3";
    expect(ok(m)).toBe(false);
  });
  it("the frozen M4-B and M4-C validators accept a real synthesis message", () => {
    const { message } = run([...base([sentP(1, "A")]), section(1, "common", "Common findings", 0), { type: "text", text: "Both agree ." }], [sentP(1, "A")]);
    expect(message.sections).toBeDefined();
    expect(m4cValidConversation(conv([message]))).toBe(true);
    expect(m4bValidConversation(conv([message]))).toBe(true);
  });
});

describe("storage: survives save, export and import; worst case fits", () => {
  it("round-trips through the store, export and import (the second import skips)", async () => {
    const sent = [sentP(1, "A"), sentP(2, "B", 2)];
    const { message } = run([...base(sent), section(1, "common", "Common findings", 0), { type: "text", text: "Both agree ." }], sent);
    const user: StoredMessage = { id: "u1", role: "user", text: "Synthesize the passages from 2 sources.", citations: [], status: "complete", scope: "project", synthesis: { ...SYNTH }, createdAt: 4 };
    const a = createMemoryConversationStore();
    const c = await a.createConversation({ projectId: "p1", documentId: "d1" });
    await a.appendMessage(c.id, user);
    await a.appendMessage(c.id, message);
    const exported = await a.exportAll();
    const b = createMemoryConversationStore();
    expect(await b.importAll(JSON.parse(JSON.stringify(exported)))).toMatchObject({ added: 1, rejected: 0 });
    expect(await b.importAll(JSON.parse(JSON.stringify(exported)))).toMatchObject({ added: 0, skipped: 1 });
    const back = (await b.exportAll()).conversations[0].messages;
    expect(back[0].synthesis).toEqual(user.synthesis);
    expect(back[1].sections).toEqual(message.sections);
    expect(back[1].synthesis).toEqual(SYNTH);
  });

  it("worst case (40 passages, 8 sources, 36 statements, 6 sections) fits 64 KB without losing citations, statements, classes or sections", () => {
    const long = "The treatment was effective in most patients and the trial reported durable outcomes. ".repeat(40);
    const sent = Array.from({ length: 40 }, (_, i) => sentP(i + 1, long, (i % 8) + 1));
    const events: AiEvent[] = [...base(sent)];
    let at = 0;
    let seq = 0;
    const ids: SectionId[] = ["common", "differences", "single", "gaps", "interpretation", "other"];
    ids.forEach((id, k) => events.push(section(++seq, id, `Heading ${k}`.slice(0, 60), 0)));
    // The sections above sit at 0 (clamped to the text so far); now stream the body.
    for (let i = 0; i < 36; i++) {
      const sentence = `Statement ${i} reports a finding `;
      events.push({ type: "text", text: sentence });
      at += sentence.length;
      const marker = `P${(i % 40) + 1}`;
      const p = sent[i % 40];
      events.push({ type: "citation", seq: ++seq, marker, from: at - sentence.length, at, kind: "evidence", ref: { ...p.ref }, label: p.label });
      events.push({ type: "text", text: ". " });
      at += 2;
      events.push({ type: "statement", seq: ++seq, from: at - sentence.length - 2, to: at - 2, cls: "cited", markers: [marker], sentences: 1, checks: [{ code: "quote_not_found", text: "a b c d" }, { code: "figure_not_found", text: "12" }, { code: "quote_in_other", text: "e f g h", marker: "P2" }, { code: "figure_in_cited", text: "7", marker }] });
    }
    const { message, state } = run(events, sent, { v: 1, sourceIds: Array.from({ length: 8 }, (_, i) => `S${i + 1}`), focus: "x".repeat(MAX_SYNTHESIS_FOCUS), promptVersion: 1 });
    expect(new TextEncoder().encode(JSON.stringify(message)).length).toBeLessThanOrEqual(DEFAULT_LIMITS.maxMessageBytes);
    expect(message.citations).toHaveLength(36);
    expect(message.statements).toHaveLength(36);
    expect(message.statements!.every((s) => s.cls === "cited")).toBe(true);
    expect(message.sections).toHaveLength(6);
    expect(message.sections).toEqual(state.sections);
    expect(message.synthesis!.sourceIds).toHaveLength(8);
    expect(message.context!.report!.sent).toHaveLength(40);
    expect(validConversation(conv([message]))).toBe(true);
  });
});

describe("M4-B and M4-C messages are unchanged by S3", () => {
  it("a chat answer built by the reducer has exactly the M4-C keys", () => {
    const sent = [sentP(1, "A")];
    const { message } = run([{ type: "start", requestId: "r", model: "m", passages: 1, omitted: 0, promptVersion: 2 }, { type: "text", text: "Plain." }, { type: "done", finish: "stop", usage: { inputTokens: 1, outputTokens: 1, estimated: false } }], sent, null);
    expect(Object.keys(message).sort()).toEqual(["citations", "context", "createdAt", "id", "model", "origin", "role", "scope", "status", "text", "usage"]);
  });
});
