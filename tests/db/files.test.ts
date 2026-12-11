import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleDeleteAccount, handleSignUp } from "../../lib/server/routes/auth";
import { handleDeleteFile, handleGetFile, handleListFiles, handlePutFile } from "../../lib/server/routes/files";
import { handlePush } from "../../lib/server/routes/data";
import { closePools } from "../../lib/server/db/scope";
import { createFsObjectStore, pdfKey, setObjectStore } from "../../lib/server/objects/store";
import { createTestDb, dbEnabled, type TestDb } from "./harness";

const T = 1_700_000_000_000;
const HOST = "localhost:3000";
let db: TestDb;
let dir = "";
const bytes = (tag: string) => new TextEncoder().encode(`%PDF-1.4\n${tag}\n%%EOF`);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const rq = (path: string, init: { method?: string; body?: BodyInit | null; cookie?: string; type?: string; headers?: Record<string, string> } = {}) =>
  new Request(`http://${HOST}${path}`, { method: init.method ?? "GET", headers: { host: HOST, ...(init.type ? { "content-type": init.type } : {}), ...(init.cookie ? { cookie: init.cookie } : {}), ...init.headers }, body: init.body ?? undefined });
const cookieOf = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0];
const record = (id: string, b: Uint8Array) => ({ id, sourceId: "S1", filename: `${id}.pdf`, size: b.length, hash: sha(b), pageCount: 1, importedAt: T, extraction: { status: "pending", updatedAt: T } });
const pushPdf = (cookie: string, id: string, b: Uint8Array) => handlePush(rq("/api/sync/push", { method: "POST", type: "application/json", cookie, body: JSON.stringify({ sources: [{ id: "S1", type: "book", title: "B", authors: [{ family: "A" }], createdAt: T, updatedAt: T }], pdfFiles: [record(id, b)] }) }));
const put = (cookie: string, id: string, b: Uint8Array, type = "application/pdf") => handlePutFile(rq(`/api/files/${id}`, { method: "PUT", cookie, type, body: b as BodyInit }), id);

describe.skipIf(!dbEnabled)("PDF object storage", () => {
  let A = "", B = "", idA = "";
  beforeAll(async () => {
    db = await createTestDb();
    const u = (role: string) => { const x = new URL(db.ownerUrl); x.username = role; return x.toString(); };
    process.env.SCHOLARA_DATABASE_URL_APP = u("scholara_app");
    process.env.SCHOLARA_DATABASE_URL_AUTH = u("scholara_auth");
    dir = mkdtempSync(join(tmpdir(), "scholara-objects-"));
    setObjectStore(createFsObjectStore(dir));
    const mk = async (email: string) => handleSignUp(rq("/api/auth/signup", { method: "POST", type: "application/json", body: JSON.stringify({ email, password: "a long enough password" }) }));
    const ra = await mk("a@example.com");
    idA = (await ra.json()).account.id;
    A = cookieOf(ra);
    B = cookieOf(await mk("b@example.com"));
  });
  afterAll(async () => {
    setObjectStore(undefined);
    await closePools();
    await db?.drop();
    rmSync(dir, { recursive: true, force: true });
  });

  it("uploads, lists, downloads identical bytes and verifies the hash", async () => {
    const b = bytes("paper one");
    expect((await pushPdf(A, "pdf-1", b)).status).toBe(200);
    expect((await put(A, "pdf-1", b)).status).toBe(200);
    const list = await (await handleListFiles(rq("/api/files", { cookie: A }))).json();
    expect(list.files).toEqual([expect.objectContaining({ id: "pdf-1", sha256: sha(b), hasObject: true })]);
    expect(list.usedBytes).toBe(b.length);
    const got = await handleGetFile(rq("/api/files/pdf-1", { cookie: A }), "pdf-1");
    expect(got.status).toBe(200);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(b);
    expect(got.headers.get("content-type")).toBe("application/pdf");
    expect(got.headers.get("x-content-type-options")).toBe("nosniff");
    expect(got.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(got.headers.get("cache-control")).toMatch(/no-store/);
  });
  it("needs a session, the same origin and the right content type", async () => {
    expect((await handleGetFile(rq("/api/files/pdf-1"), "pdf-1")).status).toBe(401);
    expect((await put("", "pdf-1", bytes("x"))).status).toBe(401);
    expect((await handleGetFile(rq("/api/files/pdf-1", { cookie: A, headers: { origin: "https://evil.example" } }), "pdf-1")).status).toBe(403);
    expect((await put(A, "pdf-1", bytes("paper one"), "text/plain")).status).toBe(415);
  });
  it("refuses a file whose bytes, size or type do not match its record", async () => {
    const real = bytes("real contents");
    await pushPdf(A, "pdf-2", real);
    expect((await put(A, "pdf-2", bytes("fake contents"))).status).toBe(422); // same length, different bytes -> hash
    expect((await put(A, "pdf-2", bytes("short"))).status).toBe(422); // wrong size
    expect((await put(A, "pdf-2", new Uint8Array([...real].map(() => 65)))).status).toBe(422); // same size, not a PDF
    expect((await handleGetFile(rq("/api/files/pdf-2", { cookie: A }), "pdf-2")).status).toBe(404);
    expect((await put(A, "never-registered", real)).status).toBe(404);
  });
  it("another account cannot read, replace, delete or list it", async () => {
    const b = bytes("paper one");
    expect((await handleGetFile(rq("/api/files/pdf-1", { cookie: B }), "pdf-1")).status).toBe(404);
    expect((await put(B, "pdf-1", b)).status).toBe(404);
    expect((await handleDeleteFile(rq("/api/files/pdf-1", { method: "DELETE", cookie: B }), "pdf-1")).status).toBe(404);
    expect((await (await handleListFiles(rq("/api/files", { cookie: B }))).json()).files).toEqual([]);
    // B registers the same id with the same bytes: stored separately, A's copy untouched
    await pushPdf(B, "pdf-1", b);
    expect((await put(B, "pdf-1", b)).status).toBe(200);
    expect(existsSync(join(dir, pdfKey(idA, "pdf-1")))).toBe(true);
    expect((await handleGetFile(rq("/api/files/pdf-1", { cookie: A }), "pdf-1")).status).toBe(200);
  });
  it("rejects path-like ids", async () => {
    for (const id of ["..", "a/b", "%2e%2e", "x".repeat(200)]) expect([400, 404]).toContain((await handleGetFile(rq(`/api/files/${id}`, { cookie: A }), id)).status);
    expect(() => pdfKey(idA, "../x")).toThrow();
  });
  it("enforces the per-account allowance", async () => {
    process.env.SCHOLARA_USER_QUOTA_MB = "1";
    try {
      const big = new Uint8Array(900 * 1024); big.set(bytes("big"));
      await pushPdf(A, "pdf-big", big);
      expect((await put(A, "pdf-big", big)).status).toBe(200);
      const big2 = new Uint8Array(900 * 1024); big2.set(bytes("big two"));
      await pushPdf(A, "pdf-big2", big2);
      const r = await put(A, "pdf-big2", big2);
      expect(r.status).toBe(413);
      expect((await r.json()).error.code).toBe("quota");
    } finally { delete process.env.SCHOLARA_USER_QUOTA_MB; }
  });
  it("deleting removes the bytes and the record is marked for other devices", async () => {
    const r = await handleDeleteFile(rq("/api/files/pdf-big", { method: "DELETE", cookie: A }), "pdf-big");
    expect(r.status).toBe(200);
    expect(existsSync(join(dir, pdfKey(idA, "pdf-big")))).toBe(false);
    expect((await handleGetFile(rq("/api/files/pdf-big", { cookie: A }), "pdf-big")).status).toBe(404);
    const list = (await (await handleListFiles(rq("/api/files", { cookie: A }))).json()).files;
    expect(list.find((f: { id: string }) => f.id === "pdf-big")).toMatchObject({ hasObject: false, deletedAt: expect.any(Number) });
  });
  it("a client cannot point a record at another user's object", async () => {
    await handlePush(rq("/api/sync/push", { method: "POST", type: "application/json", cookie: B, body: JSON.stringify({ pdfFiles: [{ ...record("pdf-evil", bytes("e")), objectKey: pdfKey(idA, "pdf-1") }] }) }));
    expect((await handleGetFile(rq("/api/files/pdf-evil", { cookie: B }), "pdf-evil")).status).toBe(404);
  });
  it("deleting the account removes its files", async () => {
    expect(existsSync(join(dir, `u/${idA}`))).toBe(true);
    const r = await handleDeleteAccount(rq("/api/account/delete", { method: "POST", cookie: A, type: "application/json", body: JSON.stringify({ password: "a long enough password" }) }));
    expect(r.status).toBe(200);
    expect(existsSync(join(dir, `u/${idA}`))).toBe(false);
  });
});
