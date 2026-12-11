import { describe, expect, it } from "vitest";
import { createMemoryConversationStore, type Conversation, type StoredMessage } from "../lib/ai/conversation";
import { createPersistentStore, type PersistState, type R, type RemoteConversations } from "../lib/ai/client/persistent-store";
import { M4C_ANSWER } from "./m4c-frozen";

const T = 1_700_000_000_000;
const msg = (id: string, role: "user" | "assistant" = "user"): StoredMessage => ({ ...(structuredClone(M4C_ANSWER) as unknown as StoredMessage), id, role, createdAt: T });

function fakeRemote(script: (op: string, n: number) => R | undefined = () => undefined) {
  const log: string[] = [];
  const saved = new Map<string, Conversation>();
  let n = 0;
  const go = <T,>(op: string, run: () => R<T>): Promise<R<T>> => { log.push(op); const s = script(op, ++n); return Promise.resolve((s as R<T> | undefined) ?? run()); };
  const remote: RemoteConversations = {
    create: (c) => go(`create:${c.id}`, () => { if (!saved.has(c.id)) saved.set(c.id, { id: c.id, schemaVersion: 1, projectId: c.projectId, documentId: c.documentId, title: c.title, createdAt: c.createdAt, updatedAt: c.createdAt, messages: [] }); return { ok: true, value: {} }; }),
    append: (id, m) => go(`append:${id}:${m.id}`, () => { const c = saved.get(id); if (!c) return { ok: false, status: 404, message: "missing" }; if (!c.messages.some((x) => x.id === m.id)) c.messages.push(m); return { ok: true, value: {} }; }),
    rename: (id, t) => go(`rename:${id}`, () => { const c = saved.get(id); if (c) c.title = t; return { ok: true, value: {} }; }),
    remove: (id) => go(`remove:${id}`, () => { saved.delete(id); return { ok: true, value: {} }; }),
    list: (q) => go("list", () => ({ ok: true, value: [...saved.values()].filter((c) => c.projectId === q.projectId && (!q.documentId || c.documentId === q.documentId)).map(({ messages, ...h }) => ({ ...h, messageCount: messages.length })) })),
    get: (id) => go(`get:${id}`, () => (saved.has(id) ? { ok: true, value: structuredClone(saved.get(id)!) } : { ok: false, status: 404, message: "missing" })),
  };
  return { remote, log, saved };
}
const setup = (script?: Parameters<typeof fakeRemote>[0], on = { v: true }) => {
  const fr = fakeRemote(script);
  const states: PersistState[] = [];
  const retries: (() => void)[] = [];
  const store = createPersistentStore({ memory: createMemoryConversationStore(), remote: fr.remote, enabled: () => on.v, onState: (s) => states.push(s), schedule: (fn) => { retries.push(fn); } });
  return { ...fr, store, states, retries, on };
};

describe("persistent conversation store", () => {
  it("sends the conversation and its messages in order, with the snapshots unchanged", async () => {
    const t = setup();
    const c = await t.store.createConversation({ projectId: "p1", documentId: "d1", title: "Q" });
    await t.store.appendMessage(c.id, msg("m1"));
    await t.store.appendMessage(c.id, msg("m2", "assistant"));
    await t.store.flush();
    expect(t.log).toEqual([`create:${c.id}`, `append:${c.id}:m1`, `append:${c.id}:m2`]);
    expect(t.saved.get(c.id)!.messages).toEqual([msg("m1"), msg("m2", "assistant")]);
    expect(t.store.state().pending).toBe(0);
  });
  it("sends nothing while saving is off, and keeps working in memory", async () => {
    const t = setup(undefined, { v: false });
    const c = await t.store.createConversation({ projectId: "p1", documentId: "d1", title: "Q" });
    await t.store.appendMessage(c.id, msg("m1"));
    expect(t.log).toEqual([]);
    expect((await t.store.getConversation(c.id))?.messages).toHaveLength(1);
    expect(await t.store.restoreLatest("p1", "d1")).toBeUndefined();
    expect(await t.store.history("p1", "d1")).toEqual([]);
  });
  it("offline: chatting continues, writes wait in order and go out when the network returns", async () => {
    let down = true;
    const t = setup((op) => (down ? { ok: false, status: 0, message: "offline" } : undefined));
    const c = await t.store.createConversation({ projectId: "p1", documentId: "d1", title: "Q" });
    await t.store.appendMessage(c.id, msg("m1"));
    await t.store.appendMessage(c.id, msg("m2"));
    expect(t.store.state()).toMatchObject({ pending: 3, paused: null });
    expect(t.store.state().lastError).toMatch(/offline/);
    expect(t.retries.length).toBeGreaterThan(0);
    down = false;
    await t.store.flush();
    expect(t.store.state().pending).toBe(0);
    expect(t.saved.get(c.id)!.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
  });
  it("an ended session pauses sending and does not retry until asked", async () => {
    let expired = true;
    const t = setup(() => (expired ? { ok: false, status: 401, message: "no" } : undefined));
    const c = await t.store.createConversation({ projectId: "p1", title: "Q" });
    await t.store.appendMessage(c.id, msg("m1"));
    expect(t.store.state()).toMatchObject({ paused: "unauthorized", pending: 2 });
    expect(t.retries).toEqual([]);
    expired = false;
    await t.store.flush();
    expect(t.store.state()).toMatchObject({ paused: null, pending: 0 });
  });
  it("a write the server will never accept is dropped and counted, and the rest still goes through", async () => {
    const t = setup((op) => (op.startsWith("append:") && op.endsWith(":big") ? { ok: false, status: 413, message: "too large" } : undefined));
    const c = await t.store.createConversation({ projectId: "p1", title: "Q" });
    await t.store.appendMessage(c.id, msg("big"));
    await t.store.appendMessage(c.id, msg("ok"));
    await t.store.flush();
    expect(t.store.state()).toMatchObject({ pending: 0, rejected: 1 });
    expect(t.saved.get(c.id)!.messages.map((m) => m.id)).toEqual(["ok"]);
  });
  it("restores the latest saved conversation into a fresh page, and lists the earlier ones", async () => {
    const a = setup();
    const c1 = await a.store.createConversation({ projectId: "p1", documentId: "d1", title: "first" });
    await a.store.appendMessage(c1.id, msg("m1"));
    await a.store.flush();
    const fresh = createPersistentStore({ memory: createMemoryConversationStore(), remote: a.remote, enabled: () => true });
    const got = await fresh.restoreLatest("p1", "d1");
    expect(got?.id).toBe(c1.id);
    expect(got?.messages).toEqual([msg("m1")]);
    expect((await fresh.getConversation(c1.id))?.messages).toHaveLength(1); // now in memory: the chat can continue it
    await fresh.appendMessage(c1.id, msg("m2"));
    await fresh.flush();
    expect(a.saved.get(c1.id)!.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect((await fresh.history("p1", "d1")).map((h) => h.id)).toEqual([c1.id]);
    expect(await fresh.restoreLatest("p1", "other-doc")).toBeUndefined();
    expect(await fresh.restoreLatest("other-project", "d1")).toBeUndefined();
  });
  it("switching saving on uploads what is already in the page; deleting removes it from the account", async () => {
    const on = { v: false };
    const t = setup(undefined, on);
    const c = await t.store.createConversation({ projectId: "p1", documentId: "d1", title: "Q" });
    await t.store.appendMessage(c.id, msg("m1"));
    on.v = true;
    await t.store.uploadExisting();
    expect(t.saved.get(c.id)?.messages).toHaveLength(1);
    await t.store.deleteConversation(c.id);
    await t.store.flush();
    expect(t.saved.has(c.id)).toBe(false);
  });
});
