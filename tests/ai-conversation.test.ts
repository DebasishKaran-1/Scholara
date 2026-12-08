import { describe, expect, it } from "vitest";
import {
  byteSize,
  ConversationStoreError,
  createMemoryConversationStore,
  QUOTE_SNAPSHOT_CHARS,
  quoteSnapshot,
  type StoredMessage,
} from "../lib/ai/conversation";

let n = 0;
const msg = (over: Partial<StoredMessage> = {}): StoredMessage => ({
  id: `m-${++n}`,
  role: "assistant",
  text: "An answer [cited].",
  citations: [{ marker: "P1", kind: "pdf", ref: { sourceId: "S1", fileId: "pdf-1", page: 3 }, label: "A (2020), PDF page 3", at: 10, quote: quoteSnapshot("passage text") }],
  status: "complete",
  context: { passages: 4, omitted: 2 },
  createdAt: 1,
  ...over,
});

const expectError = async (p: Promise<unknown>, kind: ConversationStoreError["kind"]) => {
  await expect(p).rejects.toBeInstanceOf(ConversationStoreError);
  await expect(p).rejects.toMatchObject({ kind });
};

describe("memory ConversationStore", () => {
  it("creates, appends, lists by project newest first, renames and deletes", async () => {
    let t = 100;
    const s = createMemoryConversationStore({ now: () => t++ });
    const a = await s.createConversation({ projectId: "p1", documentId: "d1", title: "  First   chat " });
    const b = await s.createConversation({ projectId: "p1" });
    await s.createConversation({ projectId: "p2" });
    expect(a.id).toMatch(/^conv-/);
    expect(a.title).toBe("First chat");
    expect(b.title).toBe("New conversation");
    await s.appendMessage(a.id, msg({ role: "user", citations: [] }));
    await s.appendMessage(a.id, msg());
    const list = await s.listConversations({ projectId: "p1" });
    expect(list.map((c) => [c.id, c.messageCount])).toEqual([
      [a.id, 2],
      [b.id, 0],
    ]);
    await s.renameConversation(b.id, "Renamed");
    expect((await s.getConversation(b.id))!.title).toBe("Renamed");
    await s.deleteConversation(b.id);
    expect(await s.getConversation(b.id)).toBeUndefined();
    await expectError(s.deleteConversation(b.id), "not_found");
  });

  it("returns copies: changing a returned object does not change the store", async () => {
    const s = createMemoryConversationStore();
    const c = await s.createConversation({ projectId: "p" });
    await s.appendMessage(c.id, msg());
    const got = (await s.getConversation(c.id))!;
    got.messages[0].text = "tampered";
    expect((await s.getConversation(c.id))!.messages[0].text).toBe("An answer [cited].");
  });

  it("rejects invalid and duplicate messages without changing anything", async () => {
    const s = createMemoryConversationStore();
    const c = await s.createConversation({ projectId: "p" });
    const m = msg();
    await s.appendMessage(c.id, m);
    await expectError(s.appendMessage(c.id, m), "invalid");
    await expectError(s.appendMessage(c.id, { ...msg(), status: "weird" } as unknown as StoredMessage), "invalid");
    await expectError(s.appendMessage(c.id, msg({ citations: [{ ...msg().citations[0], quote: "x".repeat(QUOTE_SNAPSHOT_CHARS + 1) }] })), "invalid");
    await expectError(s.appendMessage("nope", msg()), "not_found");
    expect((await s.getConversation(c.id))!.messages).toHaveLength(1);
  });

  it("enforces the per-conversation message limit and the per-message size limit", async () => {
    const s = createMemoryConversationStore({ limits: { maxMessagesPerConversation: 3, maxMessageBytes: 2000 } });
    const c = await s.createConversation({ projectId: "p" });
    for (let i = 0; i < 3; i++) await s.appendMessage(c.id, msg());
    await expectError(s.appendMessage(c.id, msg()), "limit");
    const d = await s.createConversation({ projectId: "p" });
    await expectError(s.appendMessage(d.id, msg({ text: "x".repeat(3000) })), "limit");
    expect((await s.getConversation(d.id))!.messages).toHaveLength(0);
  });

  it("enforces the per-project and total limits, and the quota share when the quota is known", async () => {
    const one = byteSize(msg());
    const s = createMemoryConversationStore({ limits: { maxProjectBytes: 4 * one, maxTotalBytes: 10 * one } });
    const a = await s.createConversation({ projectId: "pa" });
    let stored = 0;
    try {
      for (let i = 0; i < 10; i++) {
        await s.appendMessage(a.id, msg());
        stored++;
      }
    } catch (e) {
      expect(e).toMatchObject({ kind: "limit", message: expect.stringContaining("project") });
    }
    expect(stored).toBeGreaterThan(0);
    expect(stored).toBeLessThan(4);

    const q = createMemoryConversationStore({ quotaBytes: () => 10 * one, limits: { maxQuotaShare: 0.5 } });
    expect((await q.usage()).limitBytes).toBe(5 * one);
    const unknown = createMemoryConversationStore({ quotaBytes: () => undefined });
    expect((await unknown.usage()).limitBytes).toBe(50 * 1024 * 1024);
  });

  it("never deletes anything to make room", async () => {
    const one = byteSize(msg());
    const s = createMemoryConversationStore({ limits: { maxTotalBytes: 3 * one } });
    const c = await s.createConversation({ projectId: "p" });
    const ok: string[] = [];
    for (let i = 0; i < 6; i++) {
      const m = msg();
      try {
        await s.appendMessage(c.id, m);
        ok.push(m.id);
      } catch {
        /* limit */
      }
    }
    expect((await s.getConversation(c.id))!.messages.map((m) => m.id)).toEqual(ok);
  });

  it("reports usage and warns near the limit", async () => {
    const one = byteSize(msg());
    const s = createMemoryConversationStore({ limits: { maxTotalBytes: 10 * one, warnAt: 0.5 } });
    const c = await s.createConversation({ projectId: "p" });
    expect((await s.usage()).nearLimit).toBe(false);
    for (let i = 0; i < 6; i++) await s.appendMessage(c.id, msg());
    const u = await s.usage();
    expect(u).toMatchObject({ conversations: 1, messages: 6, nearLimit: true });
    expect(u.approxBytes).toBeGreaterThan(5 * one);
  });

  it("export/import round-trips, is idempotent by id and rejects malformed records", async () => {
    const s = createMemoryConversationStore();
    const c = await s.createConversation({ projectId: "p", title: "Keep" });
    await s.appendMessage(c.id, msg());
    const dump = await s.exportAll();
    expect(dump).toMatchObject({ format: "scholara-ai-conversations", schemaVersion: 1 });

    const t = createMemoryConversationStore();
    expect(await t.importAll(JSON.parse(JSON.stringify(dump)))).toEqual({ added: 1, skipped: 0, rejected: 0 });
    expect(await t.importAll(dump)).toEqual({ added: 0, skipped: 1, rejected: 0 });
    expect(await t.getConversation(c.id)).toEqual(await s.getConversation(c.id));

    const bad = { ...dump, conversations: [{ ...dump.conversations[0], id: "conv-other", messages: [{ nope: true }] }, { id: 5 }] };
    expect(await t.importAll(bad)).toEqual({ added: 0, skipped: 0, rejected: 2 });
    await expectError(t.importAll({ format: "other" }), "invalid");
    await expectError(t.importAll(null), "invalid");
  });

  it("rejects imported conversations that would exceed a limit", async () => {
    const s = createMemoryConversationStore();
    const c = await s.createConversation({ projectId: "p" });
    for (let i = 0; i < 5; i++) await s.appendMessage(c.id, msg());
    const t = createMemoryConversationStore({ limits: { maxMessagesPerConversation: 3 } });
    expect(await t.importAll(await s.exportAll())).toEqual({ added: 0, skipped: 0, rejected: 1 });
  });

  it("snapshots quotes to at most 500 characters", () => {
    expect(quoteSnapshot("  a \n b ")).toBe("a b");
    const q = quoteSnapshot("y".repeat(2000));
    expect(q.length).toBe(QUOTE_SNAPSHOT_CHARS);
    expect(q.endsWith("…")).toBe(true);
  });
});
