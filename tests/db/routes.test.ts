import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleDeleteAccount, handleMe, handleSignIn, handleSignOut, handleSignOutAll, handleSignUp } from "../../lib/server/routes/auth";
import { handleCounts, handleExport, handleImport, handlePull, handlePush, handleUndoImport } from "../../lib/server/routes/data";
import { closePools } from "../../lib/server/db/scope";
import { createTestDb, dbEnabled, type TestDb } from "./harness";

/** The HTTP layer end to end against a real database: sessions, cookies, same-origin, caps, and that no route answers without a session. */

const T = 1_700_000_000_000;
let db: TestDb;
const HOST = "localhost:3000";
const req = (path: string, init: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {}) =>
  new Request(`http://${HOST}${path}`, {
    method: init.method ?? "GET",
    headers: { host: HOST, ...(init.body !== undefined ? { "content-type": "application/json" } : {}), ...(init.cookie ? { cookie: init.cookie } : {}), ...init.headers },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
const cookieOf = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0];
const lib = (tag: string) => ({
  projects: [{ id: "p1", name: tag, createdAt: T, updatedAt: T }],
  documents: [{ id: "d1", projectId: "p1", title: tag, content: `<p>${tag}</p>`, createdAt: T, updatedAt: T }],
  sources: [{ id: "S1", type: "book", title: tag, authors: [{ family: "A" }], createdAt: T, updatedAt: T }],
});

describe.skipIf(!dbEnabled)("HTTP routes", () => {
  beforeAll(async () => {
    db = await createTestDb();
    const u = (role: string) => { const x = new URL(db.ownerUrl); x.username = role; return x.toString(); };
    process.env.SCHOLARA_DATABASE_URL_APP = u("scholara_app");
    process.env.SCHOLARA_DATABASE_URL_AUTH = u("scholara_auth");
  });
  afterAll(async () => {
    await closePools();
    await db?.drop();
  });

  it("no data route answers without a valid session", async () => {
    for (const [h, r] of [
      [handlePull, req("/api/sync/pull")], [handleCounts, req("/api/sync/counts")], [handleExport, req("/api/account/export")],
      [handlePush, req("/api/sync/push", { method: "POST", body: {} })], [handleImport, req("/api/import/batch", { method: "POST", body: {} })],
      [handleUndoImport, req("/api/import/undo", { method: "POST", body: {} })], [handleSignOutAll, req("/api/auth/signout-all", { method: "POST" })],
      [handleDeleteAccount, req("/api/account/delete", { method: "POST", body: {} })],
    ] as const) expect((await h(r)).status).toBe(401);
    expect((await handlePull(req("/api/sync/pull", { cookie: "scholara_session=forged" }))).status).toBe(401);
  });

  it("signs up with a hardened cookie and /me reports the account", async () => {
    const r = await handleSignUp(req("/api/auth/signup", { method: "POST", body: { email: "a@example.com", password: "a long enough password" } }));
    expect(r.status).toBe(201);
    const sc = r.headers.get("set-cookie")!;
    expect(sc).toMatch(/HttpOnly/);
    expect(sc).toMatch(/SameSite=Lax/);
    expect(sc).toMatch(/Path=\//);
    expect(JSON.stringify(await r.json())).not.toMatch(/password|hash/i);
    const me = await (await handleMe(req("/api/auth/me", { cookie: cookieOf(r) }))).json();
    expect(me).toMatchObject({ backend: true, account: { email: "a@example.com" } });
    expect(await (await handleMe(req("/api/auth/me"))).json()).toMatchObject({ backend: true, account: null });
  });
  it("the cookie is Secure behind HTTPS", async () => {
    const r = await handleSignUp(req("/api/auth/signup", { method: "POST", body: { email: "s@example.com", password: "a long enough password" }, headers: { "x-forwarded-proto": "https" } }));
    expect(r.headers.get("set-cookie")).toMatch(/Secure/);
  });
  it("refuses other origins and non-JSON bodies", async () => {
    expect((await handleSignIn(req("/api/auth/signin", { method: "POST", body: { email: "a@example.com", password: "x" }, headers: { origin: "https://evil.example" } }))).status).toBe(403);
    expect((await handleSignIn(req("/api/auth/signin", { method: "POST", body: { email: "a@example.com", password: "x" }, headers: { "sec-fetch-site": "cross-site" } }))).status).toBe(403);
    expect((await handleSignIn(new Request(`http://${HOST}/api/auth/signin`, { method: "POST", headers: { host: HOST, "content-type": "text/plain" }, body: "x" }))).status).toBe(415);
  });
  it("signin errors do not reveal whether an email exists", async () => {
    const a = await handleSignIn(req("/api/auth/signin", { method: "POST", body: { email: "a@example.com", password: "wrong wrong wrong" } }));
    const b = await handleSignIn(req("/api/auth/signin", { method: "POST", body: { email: "nobody@example.com", password: "wrong wrong wrong" } }));
    expect(a.status).toBe(401);
    expect(await a.json()).toEqual(await b.json());
  });
  it("rate-limits repeated sign-in attempts across requests", async () => {
    let last = 0;
    for (let i = 0; i < 20; i++) last = (await handleSignIn(req("/api/auth/signin", { method: "POST", body: { email: "spray@example.com", password: "x".repeat(12) }, headers: { "x-forwarded-for": "9.9.9.9" } }))).status;
    expect(last).toBe(429);
  });
  it("two accounts: each syncs, imports and exports only their own library", async () => {
    const a = await handleSignIn(req("/api/auth/signin", { method: "POST", body: { email: "a@example.com", password: "a long enough password" } }));
    const sb = await handleSignUp(req("/api/auth/signup", { method: "POST", body: { email: "b@example.com", password: "another long password" } }));
    const A = cookieOf(a), B = cookieOf(sb);
    const pa = await handlePush(req("/api/sync/push", { method: "POST", body: lib("alice"), cookie: A }));
    expect(pa.status).toBe(200);
    const pb = await handlePush(req("/api/sync/push", { method: "POST", body: lib("bob"), cookie: B }));
    expect(pb.status).toBe(200);
    const pullA = await (await handlePull(req("/api/sync/pull?cursor=0", { cookie: A }))).json();
    expect(JSON.stringify(pullA)).toContain("alice");
    expect(JSON.stringify(pullA)).not.toContain("bob");
    const exportB = await (await handleExport(req("/api/account/export", { cookie: B }))).json();
    expect(exportB.format).toBe("scholara-export-1");
    expect(JSON.stringify(exportB)).not.toContain("alice");
    const imp = await handleImport(req("/api/import/batch", { method: "POST", body: { batchId: "b-1", library: lib("bob") }, cookie: B }));
    const rep = await imp.json();
    expect(rep.report.unchanged.documents).toBe(1);
    expect((await (await handleCounts(req("/api/sync/counts", { cookie: A }))).json()).counts.documents).toBe(1);
  });
  it("rejects malformed bodies without applying anything", async () => {
    const s = await handleSignIn(req("/api/auth/signin", { method: "POST", body: { email: "a@example.com", password: "a long enough password" } }));
    const c = cookieOf(s);
    for (const body of [{ documents: [{ id: "x" }] }, { sources: [{ id: "s", type: "alien", title: "t", authors: [], createdAt: 1, updatedAt: 1 }] }, { projects: "nope" }, { documents: Array.from({ length: 6000 }, (_, i) => ({ id: `d${i}` })) }]) {
      const r = await handlePush(req("/api/sync/push", { method: "POST", body, cookie: c }));
      expect(r.status).toBe(400);
    }
    expect((await handlePull(req("/api/sync/pull?cursor=abc", { cookie: c }))).status).toBe(400);
    expect((await handleImport(req("/api/import/batch", { method: "POST", body: { batchId: "../x", library: {} }, cookie: c }))).status).toBe(400);
  });
  it("signing out ends the session on the server; the old cookie then gets 401", async () => {
    const s = await handleSignIn(req("/api/auth/signin", { method: "POST", body: { email: "a@example.com", password: "a long enough password" } }));
    const c = cookieOf(s);
    expect((await handleCounts(req("/api/sync/counts", { cookie: c }))).status).toBe(200);
    const out = await handleSignOut(req("/api/auth/signout", { method: "POST", cookie: c }));
    expect(out.headers.get("set-cookie")).toMatch(/Max-Age=0/);
    expect((await handleCounts(req("/api/sync/counts", { cookie: c }))).status).toBe(401);
  });
  it("deleting the account needs the password and removes the library", async () => {
    const s = await handleSignIn(req("/api/auth/signin", { method: "POST", body: { email: "b@example.com", password: "another long password" } }));
    const c = cookieOf(s);
    expect((await handleDeleteAccount(req("/api/account/delete", { method: "POST", body: { password: "wrong wrong wrong" }, cookie: c }))).status).toBe(401);
    expect((await handleDeleteAccount(req("/api/account/delete", { method: "POST", body: { password: "another long password" }, cookie: c }))).status).toBe(200);
    expect((await handleCounts(req("/api/sync/counts", { cookie: c }))).status).toBe(401);
    expect((await db.ownerPool.query("select count(*)::int as n from documents where title = 'bob'")).rows[0].n).toBe(0);
  });
});
