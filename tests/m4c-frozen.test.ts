import { describe, expect, it } from "vitest";
import { createMemoryConversationStore, SCHEMA_VERSION, type StoredMessage, validConversation } from "../lib/ai/conversation";
import { M4B_ANSWER, m4bValidConversation } from "./m4b-frozen";
import { M4C_ANSWER, m4cValidConversation, m4cValidMessage } from "./m4c-frozen";

/**
 * M4-D S0 (decision D10): the frozen M4-C validators. They prove, before any synthesis code exists, that
 *  (1) a message with extra OPTIONAL fields (what M4-D will add) is still accepted by the validators an M4-C build shipped with;
 *  (2) M4-C and M4-B messages stay accepted by the current validators and survive store, export and import unchanged;
 *  (3) the frozen copy is a real validator (it still rejects what M4-C rejected).
 * The "extra fields" below are plain test data. No M4-D field exists in application code yet.
 */

/** A mutable view of the frozen answer, for breaking one field at a time. */
type Loose = { citations: Record<string, unknown>[]; statements: { cls: unknown; checks: Record<string, unknown>[] }[]; status: unknown };

const conv = (messages: unknown[], over: Record<string, unknown> = {}) => ({
  id: "c1",
  schemaVersion: 1,
  projectId: "p1",
  documentId: "d1",
  title: "T",
  createdAt: 1,
  updatedAt: 2,
  messages,
  ...over,
});
const withExtras = () => ({
  ...structuredClone(M4C_ANSWER),
  id: "m-extras-1",
  sections: [{ id: "common", title: "Common findings", at: 0 }, { id: "other", title: "A heading the model made up", at: 44 }],
  synthesis: { v: 1, sourceIds: ["S1", "S2"], focus: "attention", promptVersion: 1 },
  statements: M4C_ANSWER.statements.map((s) => ({ ...s, section: "common" })),
  somethingFutureThatNobodyKnows: { nested: [1, 2, 3] },
});

describe("frozen M4-C validators", () => {
  it("accept the frozen M4-C answer, and so do the current validators", () => {
    expect(m4cValidConversation(conv([M4C_ANSWER]))).toBe(true);
    expect(validConversation(conv([M4C_ANSWER]))).toBe(true);
  });

  it("accept the frozen M4-B answer too (M4-B data is still readable by an M4-C build)", () => {
    expect(m4cValidConversation(conv([M4B_ANSWER]))).toBe(true);
    expect(m4bValidConversation(conv([M4C_ANSWER]))).toBe(true); // and an M4-B build still reads an M4-C message
  });

  it("ignore unknown optional fields: a message with sections, a synthesis record, per-statement and unknown keys is accepted by M4-B, M4-C and the current validators", () => {
    const m = withExtras();
    expect(m4cValidMessage(m)).toBe(true);
    expect(m4cValidConversation(conv([m]))).toBe(true);
    expect(m4bValidConversation(conv([m]))).toBe(true);
    expect(validConversation(conv([m]))).toBe(true);
  });

  it("is a real validator: it rejects what M4-C rejected", () => {
    const bad = (mut: (m: Loose) => void) => {
      const m = structuredClone(M4C_ANSWER) as Loose;
      mut(m);
      return m;
    };
    expect(m4cValidMessage(bad((m) => (m.citations[0].quote = "x".repeat(501))))).toBe(false); // quote stays <= 500
    expect(m4cValidMessage(bad((m) => (m.citations[0].cls = "supported")))).toBe(false);
    expect(m4cValidMessage(bad((m) => (m.statements[0].cls = "interpretation_from_heading")))).toBe(false);
    expect(m4cValidMessage(bad((m) => (m.statements[1].checks[0].code = "conflict_detected")))).toBe(false);
    expect(m4cValidMessage(bad((m) => (m.citations[0].passage = "x".repeat(1201))))).toBe(false);
    expect(m4cValidMessage(bad((m) => (m.status = "verified")))).toBe(false);
    expect(m4cValidConversation(conv([M4C_ANSWER], { schemaVersion: 2 }))).toBe(false);
  });

  it("the current validators agree with the frozen ones on every rejection above", () => {
    const bad = (mut: (m: Loose) => void) => {
      const m = structuredClone(M4C_ANSWER) as Loose;
      mut(m);
      return conv([m]);
    };
    expect(validConversation(bad((m) => (m.citations[0].quote = "x".repeat(501))))).toBe(false);
    expect(validConversation(bad((m) => (m.citations[0].cls = "supported")))).toBe(false);
    expect(validConversation(bad((m) => (m.statements[1].checks[0].code = "conflict_detected")))).toBe(false);
  });

  it("an M4-C message and a message with extra fields survive store, export and a double import unchanged", async () => {
    const a = createMemoryConversationStore();
    const c = await a.createConversation({ projectId: "p1", documentId: "d1", title: "T" });
    await a.appendMessage(c.id, structuredClone(M4C_ANSWER) as StoredMessage);
    await a.appendMessage(c.id, withExtras() as unknown as StoredMessage);
    const loaded = await a.getConversation(c.id);
    expect(loaded?.messages[0]).toEqual(M4C_ANSWER); // unchanged after load
    expect(loaded?.messages[1]).toEqual(withExtras()); // extra optional fields are kept, not stripped
    const file = await a.exportAll();
    expect(file.schemaVersion).toBe(SCHEMA_VERSION);
    expect(file.conversations.every(m4cValidConversation)).toBe(true);
    const b = createMemoryConversationStore();
    expect(await b.importAll(file)).toEqual({ added: 1, skipped: 0, rejected: 0 });
    expect(await b.importAll(file)).toEqual({ added: 0, skipped: 1, rejected: 0 }); // twice: the second import skips
    expect((await b.getConversation(c.id))?.messages).toEqual(loaded?.messages);
  });

  it("the schema version stays 1", () => {
    expect(SCHEMA_VERSION).toBe(1);
  });
});
