import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleSignUp } from "../../lib/server/routes/auth";
import { handleAppendMessage, handleCreateConversation, handleDeleteConversation, handleGetConversation, handleListConversations, handleRenameConversation } from "../../lib/server/routes/conversations";
import { handleExport } from "../../lib/server/routes/data";
import { appendMessage } from "../../lib/server/dal/conversations";
import { closePools, withUser } from "../../lib/server/db/scope";
import type { StoredMessage } from "../../lib/ai/conversation";
import { M4C_ANSWER } from "../m4c-frozen";
import { createTestDb, dbEnabled, type TestDb } from "./harness";

const T = 1_700_000_000_000;
const HOST = "localhost:3000";
let db: TestDb;
const rq = (path: string, init: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) =>
  new Request(`http://${HOST}${path}`, { method: init.method ?? "GET", headers: { host: HOST, ...(init.body !== undefined ? { "content-type": "application/json" } : {}), ...(init.cookie ? { cookie: init.cookie } : {}), ...init.headers }, body: init.body !== undefined ? JSON.stringify(init.body) : undefined });
const cookieOf = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0];
const answer = (id: string, over: Record<string, unknown> = {}): StoredMessage => ({ ...structuredClone(M4C_ANSWER), id, createdAt: T + 5, ...over }) as unknown as StoredMessage;
const question = (id: string): StoredMessage => ({ id, role: "user", text: "What does the literature say?", citations: [], status: "complete", createdAt: T + 1 }) as StoredMessage;
const create = (cookie: string, id: string, projectId = "p1", documentId: string | undefined = "d1", title = "What does the literature say?") =>
  handleCreateConversation(rq(`/api/conversations/${id}`, { method: "PUT", cookie, body: { projectId, documentId, title, createdAt: T } }), id);
const append = (cookie: string, id: string, m: unknown) => handleAppendMessage(rq(`/api/conversations/${id}/messages`, { method: "POST", cookie, body: m }), id);

describe.skipIf(!dbEnabled)("account-backed conversations", () => {
  let A = "", B = "";
  beforeAll(async () => {
    db = await createTestDb();
    const u = (role: string) => { const x = new URL(db.ownerUrl); x.username = role; return x.toString(); };
    process.env.SCHOLARA_DATABASE_URL_APP = u("scholara_app");
    process.env.SCHOLARA_DATABASE_URL_AUTH = u("scholara_auth");
    const mk = async (email: string) => cookieOf(await handleSignUp(rq("/api/auth/signup", { method: "POST", body: { email, password: "a long enough password" } })));
    A = await mk("a@example.com");
    B = await mk("b@example.com");
  });
  afterAll(async () => { await closePools(); await db?.drop(); });

  it("stores a conversation and restores every message exactly, in order, with its citation and evidence snapshots", async () => {
    expect((await create(A, "c1")).status).toBe(201);
    const q = question("m-q"), a = answer("m-a", { synthesis: { v: 1, sourceIds: ["S1", "S2"], focus: "x", promptVersion: 1 }, sections: [{ id: "common", title: "Common findings", at: 0 }] });
    expect((await append(A, "c1", q)).status).toBe(201);
    expect((await append(A, "c1", a)).status).toBe(201);
    const got = await (await handleGetConversation(rq("/api/conversations/c1", { cookie: A }), "c1")).json();
    expect(got).toMatchObject({ id: "c1", projectId: "p1", documentId: "d1" });
    expect(got.messages).toEqual([q, a]); // byte-for-byte what the app stored: citations, statements, context report, synthesis
  });
  it("creating or appending twice changes nothing", async () => {
    expect((await create(A, "c1")).status).toBe(200);
    expect((await append(A, "c1", question("m-q"))).status).toBe(200);
    expect((await (await handleGetConversation(rq("/api/conversations/c1", { cookie: A }), "c1")).json()).messages).toHaveLength(2);
  });
  it("lists by project and document, most recently active first, and never across projects", async () => {
    await create(A, "c2", "p2", "d9", "Other project");
    await create(A, "c3", "p1", "d2", "Second doc");
    await append(A, "c3", question("m3"));
    const list = async (qs: string) => (await (await handleListConversations(rq(`/api/conversations?${qs}`, { cookie: A }))).json()).conversations.map((c: { id: string }) => c.id);
    expect(await list("projectId=p1")).toEqual(["c1", "c3"]);
    expect(await list("projectId=p1&documentId=d1")).toEqual(["c1"]);
    expect(await list("projectId=p2")).toEqual(["c2"]);
    expect((await handleListConversations(rq("/api/conversations", { cookie: A }))).status).toBe(400);
  });
  it("another account cannot list, read, write, rename or delete it, even knowing the id", async () => {
    expect((await (await handleListConversations(rq("/api/conversations?projectId=p1", { cookie: B }))).json()).conversations).toEqual([]);
    expect((await handleGetConversation(rq("/api/conversations/c1", { cookie: B }), "c1")).status).toBe(404);
    expect((await append(B, "c1", question("intruder"))).status).toBe(404);
    expect((await handleRenameConversation(rq("/api/conversations/c1", { method: "PATCH", cookie: B, body: { title: "hacked" } }), "c1")).status).toBe(404);
    expect((await handleDeleteConversation(rq("/api/conversations/c1", { method: "DELETE", cookie: B }), "c1")).status).toBe(404);
    // B creating the same id makes B's own conversation; A's is untouched
    expect((await create(B, "c1", "pb", "db", "B's")).status).toBe(201);
    await append(B, "c1", question("b-only"));
    const a = await (await handleGetConversation(rq("/api/conversations/c1", { cookie: A }), "c1")).json();
    expect(JSON.stringify(a)).not.toContain("b-only");
    expect(a.title).toBe("What does the literature say?");
  });
  it("needs a session and the same origin", async () => {
    expect((await handleListConversations(rq("/api/conversations?projectId=p1"))).status).toBe(401);
    expect((await handleGetConversation(rq("/api/conversations/c1"), "c1")).status).toBe(401);
    expect((await handleAppendMessage(rq("/api/conversations/c1/messages", { method: "POST", body: question("x") }), "c1")).status).toBe(401);
    expect((await handleGetConversation(rq("/api/conversations/c1", { cookie: A, headers: { origin: "https://evil.example" } }), "c1")).status).toBe(403);
  });
  it("rejects messages that are not valid stored messages, are too large, or go to a missing conversation", async () => {
    expect((await append(A, "c1", { id: "bad", role: "assistant", text: 5 })).status).toBe(400);
    expect((await append(A, "c1", { ...question("big"), text: "x".repeat(70 * 1024) })).status).toBe(413);
    expect((await append(A, "missing", question("m"))).status).toBe(404);
    expect((await create(A, "../x")).status).toBe(400);
    expect([400, 404]).toContain((await handleGetConversation(rq("/api/conversations/a%2Fb", { cookie: A }), "a/b")).status);
  });
  it("renames and deletes, removing the messages with it", async () => {
    expect((await handleRenameConversation(rq("/api/conversations/c3", { method: "PATCH", cookie: A, body: { title: "  Renamed   title " } }), "c3")).status).toBe(200);
    expect((await (await handleGetConversation(rq("/api/conversations/c3", { cookie: A }), "c3")).json()).title).toBe("Renamed title");
    expect((await handleDeleteConversation(rq("/api/conversations/c3", { method: "DELETE", cookie: A }), "c3")).status).toBe(200);
    expect((await handleGetConversation(rq("/api/conversations/c3", { cookie: A }), "c3")).status).toBe(404);
    expect((await db.ownerPool.query("select count(*)::int n from messages where conversation_id = 'c3' and user_id = (select id from users where email = 'a@example.com')")).rows[0].n).toBe(0);
  });
  it("the account export includes the conversations", async () => {
    const out = await (await handleExport(rq("/api/account/export", { cookie: A }))).json();
    expect(out.conversations.format).toBe("scholara-ai-conversations");
    expect(out.conversations.conversations.map((c: { id: string }) => c.id).sort()).toEqual(["c1", "c2"]);
    expect(JSON.stringify(out)).not.toContain("b-only");
  });
  it("caps the messages in one conversation", async () => {
    await create(A, "c-many");
    const uid = (await db.ownerPool.query("select id from users where email = 'a@example.com'")).rows[0].id as string;
    await withUser(db.appPool, uid, async (d) => { for (let i = 0; i < 500; i++) expect(await appendMessage(d, "c-many", { ...question(`q${i}`), text: "q" })).toBe("added"); });
    const r = await append(A, "c-many", { ...question("one-too-many"), text: "q" });
    expect(r.status).toBe(413);
    expect((await r.json()).error.message).toMatch(/message limit/);
  }, 120000);
});
