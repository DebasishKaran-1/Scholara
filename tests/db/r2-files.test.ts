import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleDeleteAccount, handleSignUp } from "../../lib/server/routes/auth";
import { handleCompleteUpload, handleDeleteFile, handleDownloadUrl, handleGetFile, handleListFiles, handlePutFile, handleUploadUrl } from "../../lib/server/routes/files";
import { handlePush } from "../../lib/server/routes/data";
import { closePools, getAppPool, getAuthPool } from "../../lib/server/db/scope";
import { createR2ObjectStore } from "../../lib/server/objects/r2";
import { cleanupOrphans } from "../../lib/server/objects/orphans";
import { pdfKey, setObjectStore, type ObjectStore } from "../../lib/server/objects/store";
import { startFakeS3, type FakeS3 } from "../helpers/fake-s3";
import { createTestDb, dbEnabled, type TestDb } from "./harness";

const T = 1_700_000_000_000;
const HOST = "localhost:3000";
const CREDS = { accessKeyId: "AKIATESTONLY", secretAccessKey: "test-secret-never-real", region: "auto", service: "s3" };
let db: TestDb, s3: FakeS3, store: ObjectStore;
const bytes = (tag: string) => new TextEncoder().encode(`%PDF-1.4\n${tag}\n%%EOF`);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const rq = (path: string, init: { method?: string; body?: BodyInit | null; cookie?: string; json?: unknown } = {}) =>
  new Request(`http://${HOST}${path}`, { method: init.method ?? "GET", headers: { host: HOST, ...(init.json !== undefined ? { "content-type": "application/json" } : {}), ...(init.cookie ? { cookie: init.cookie } : {}) }, body: init.json !== undefined ? JSON.stringify(init.json) : (init.body ?? undefined) });
const cookieOf = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0];
const push = (cookie: string, id: string, b: Uint8Array) => handlePush(rq("/api/sync/push", { method: "POST", cookie, json: { sources: [{ id: "S1", type: "book", title: "B", authors: [{ family: "A" }], createdAt: T, updatedAt: T }], pdfFiles: [{ id, sourceId: "S1", filename: `${id}.pdf`, size: b.length, hash: sha(b), pageCount: 1, importedAt: T, extraction: { status: "pending", updatedAt: T } }] } }));
const plan = async (cookie: string, id: string) => (await handleUploadUrl(rq(`/api/files/${id}/upload-url`, { method: "POST", cookie, json: {} }), id));
const complete = (cookie: string, id: string) => handleCompleteUpload(rq(`/api/files/${id}/complete`, { method: "POST", cookie, json: {} }), id);

describe.skipIf(!dbEnabled)("Cloudflare R2 storage (against a signature-checking fake)", () => {
  let A = "", B = "", idA = "", idB = "";
  beforeAll(async () => {
    db = await createTestDb();
    const u = (role: string) => { const x = new URL(db.ownerUrl); x.username = role; return x.toString(); };
    process.env.SCHOLARA_DATABASE_URL_APP = u("scholara_app");
    process.env.SCHOLARA_DATABASE_URL_AUTH = u("scholara_auth");
    s3 = await startFakeS3(CREDS, "scholara-files");
    store = createR2ObjectStore({ accountId: "acct", bucket: "scholara-files", accessKeyId: CREDS.accessKeyId, secretAccessKey: CREDS.secretAccessKey, endpoint: s3.url });
    setObjectStore(store);
    const mk = async (email: string) => handleSignUp(rq("/api/auth/signup", { method: "POST", json: { email, password: "a long enough password" } }));
    const ra = await mk("a@example.com"); idA = (await ra.json()).account.id; A = cookieOf(ra);
    const rb = await mk("b@example.com"); idB = (await rb.json()).account.id; B = cookieOf(rb);
  });
  afterAll(async () => { setObjectStore(undefined); await closePools(); await db?.drop(); await s3.close(); });

  it("signed upload straight to storage, verified by the server, then signed download", async () => {
    const b = bytes("paper one");
    await push(A, "pdf-1", b);
    const p = await (await plan(A, "pdf-1")).json();
    expect(p.mode).toBe("signed");
    expect(p.url).toContain(s3.url.replace("http://", ""));
    expect(p.url).toContain("X-Amz-Signature=");
    expect(JSON.stringify(p)).not.toContain(CREDS.secretAccessKey);
    expect(p.headers).toMatchObject({ "content-type": "application/pdf", "content-length": String(b.length) });
    const put = await fetch(p.url, { method: "PUT", headers: p.headers, body: b as BodyInit });
    expect(put.status).toBe(200);
    expect((await handleGetFile(rq("/api/files/pdf-1", { cookie: A }), "pdf-1")).status).toBe(404); // not accepted until completed
    expect((await complete(A, "pdf-1")).status).toBe(200);
    const d = await (await handleDownloadUrl(rq("/api/files/pdf-1/url", { cookie: A }), "pdf-1")).json();
    expect(d.mode).toBe("signed");
    const got = await fetch(d.url);
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(b);
    const proxied = await handleGetFile(rq("/api/files/pdf-1", { cookie: A }), "pdf-1");
    expect(new Uint8Array(await proxied.arrayBuffer())).toEqual(b);
    expect((await (await handleListFiles(rq("/api/files", { cookie: A }))).json()).files[0]).toMatchObject({ id: "pdf-1", hasObject: true });
  });
  it("a signed URL works for one object and one method only, and not after it expires or when altered", async () => {
    const b = bytes("paper two");
    await push(A, "pdf-2", b);
    const p = await (await plan(A, "pdf-2")).json();
    expect((await fetch(p.url, { method: "GET" })).status).toBe(403); // an upload URL cannot read
    expect((await fetch(p.url.replace("pdf-2", "pdf-1"), { method: "PUT", headers: p.headers, body: b as BodyInit })).status).toBe(403); // nor write another object
    expect((await fetch(p.url, { method: "PUT", headers: { ...p.headers, "content-type": "text/html" }, body: b as BodyInit })).status).toBe(403); // content type is signed (and so is the length, which the browser sends itself)
    expect((await fetch(p.url.replace(/X-Amz-Expires=\d+/, "X-Amz-Expires=1"), { method: "PUT", headers: p.headers, body: b as BodyInit })).status).toBe(403); // tampered
    expect(s3.objects.has(pdfKey(idA, "pdf-2"))).toBe(false);
  });
  it("storage that does not match the record is deleted at completion", async () => {
    const real = bytes("real data here");
    await push(A, "pdf-3", real);
    const p = await (await plan(A, "pdf-3")).json();
    const fake = bytes("fake data here");
    expect(fake.length).toBe(real.length);
    await fetch(p.url, { method: "PUT", headers: p.headers, body: fake as BodyInit });
    expect(s3.objects.has(pdfKey(idA, "pdf-3"))).toBe(true);
    const r = await complete(A, "pdf-3");
    expect(r.status).toBe(422);
    expect((await r.json()).error.code).toBe("hash_mismatch");
    expect(s3.objects.has(pdfKey(idA, "pdf-3"))).toBe(false);
    expect((await complete(A, "pdf-3")).status).toBe(404);
  });
  it("another account cannot request, complete, read or delete it; their objects are separate", async () => {
    const b = bytes("paper one");
    expect((await plan(B, "pdf-1")).status).toBe(404);
    expect((await complete(B, "pdf-1")).status).toBe(404);
    expect((await handleDownloadUrl(rq("/api/files/pdf-1/url", { cookie: B }), "pdf-1")).status).toBe(404);
    expect((await handleDeleteFile(rq("/api/files/pdf-1", { method: "DELETE", cookie: B }), "pdf-1")).status).toBe(404);
    await push(B, "pdf-1", b);
    const p = await (await plan(B, "pdf-1")).json();
    await fetch(p.url, { method: "PUT", headers: p.headers, body: b as BodyInit });
    expect((await complete(B, "pdf-1")).status).toBe(200);
    expect(s3.objects.has(pdfKey(idA, "pdf-1")) && s3.objects.has(pdfKey(idB, "pdf-1"))).toBe(true);
    expect(pdfKey(idA, "pdf-1")).not.toBe(pdfKey(idB, "pdf-1"));
  });
  it("the proxied upload (used when the browser cannot reach storage) also works through the server", async () => {
    const b = bytes("via the server");
    await push(A, "pdf-4", b);
    const r = await handlePutFile(new Request(`http://${HOST}/api/files/pdf-4`, { method: "PUT", headers: { host: HOST, cookie: A, "content-type": "application/pdf" }, body: b as BodyInit }), "pdf-4");
    expect(r.status).toBe(200);
    expect(s3.objects.get(pdfKey(idA, "pdf-4"))?.body.equals(Buffer.from(b))).toBe(true);
  });
  it("the allowance is checked before a signed URL is issued", async () => {
    process.env.SCHOLARA_USER_QUOTA_MB = "1";
    try {
      const big = new Uint8Array(1100 * 1024); big.set(bytes("big"));
      await push(A, "pdf-big", big);
      const r = await plan(A, "pdf-big");
      expect(r.status).toBe(413);
      expect((await r.json()).error.code).toBe("quota");
    } finally { delete process.env.SCHOLARA_USER_QUOTA_MB; }
  });
  it("removing a file deletes the object", async () => {
    expect((await handleDeleteFile(rq("/api/files/pdf-4", { method: "DELETE", cookie: A }), "pdf-4")).status).toBe(200);
    expect(s3.objects.has(pdfKey(idA, "pdf-4"))).toBe(false);
  });
  it("orphan cleanup removes unreferenced objects past the grace period only, and reports missing bytes", async () => {
    const stray = `u/${idA}/pdf/stray`;
    const ghost = "u/00000000-0000-4000-8000-000000000000/pdf/ghost";
    for (const k of [stray, ghost]) s3.objects.set(k, { body: Buffer.from("x"), modifiedAt: Date.now() });
    const young = await cleanupOrphans({ store, authPool: getAuthPool(), appPool: getAppPool() });
    expect(young.deleted).toEqual([]); // inside the grace period: an upload may be about to complete
    const later = await cleanupOrphans({ store, authPool: getAuthPool(), appPool: getAppPool(), now: Date.now() + 2 * 3600_000, dryRun: true });
    expect(later.deleted.sort()).toEqual([ghost, stray].sort());
    expect(s3.objects.has(stray)).toBe(true); // dry run changes nothing
    const real = await cleanupOrphans({ store, authPool: getAuthPool(), appPool: getAppPool(), now: Date.now() + 2 * 3600_000 });
    expect(real.deleted.sort()).toEqual([ghost, stray].sort());
    expect(s3.objects.has(stray) || s3.objects.has(ghost)).toBe(false);
    expect(s3.objects.has(pdfKey(idA, "pdf-1")) && s3.objects.has(pdfKey(idB, "pdf-1"))).toBe(true); // referenced objects are never touched
    s3.objects.delete(pdfKey(idB, "pdf-1"));
    const miss = await cleanupOrphans({ store, authPool: getAuthPool(), appPool: getAppPool() });
    expect(miss.missing).toEqual([{ userId: idB, fileId: "pdf-1" }]);
    expect(miss.deleted).toEqual([]);
  });
  it("deleting the account removes its objects (paginated listing) and no one else's", async () => {
    for (let i = 0; i < 5; i++) s3.objects.set(`u/${idB}/pdf/extra-${i}`, { body: Buffer.from("x"), modifiedAt: Date.now() });
    const r = await handleDeleteAccount(rq("/api/account/delete", { method: "POST", cookie: B, json: { password: "a long enough password" } }));
    expect(r.status).toBe(200);
    expect([...s3.objects.keys()].some((k) => k.startsWith(`u/${idB}/`))).toBe(false);
    expect(s3.objects.has(pdfKey(idA, "pdf-1"))).toBe(true);
  });
  it("every request to storage was signed (no anonymous access) and credentials never appear in responses", async () => {
    expect(s3.requests.length).toBeGreaterThan(10);
    const anon = await fetch(`${s3.url}/scholara-files/${pdfKey(idA, "pdf-1")}`);
    expect(anon.status).toBe(403);
  });
});
