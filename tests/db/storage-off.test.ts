import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleSignUp } from "../../lib/server/routes/auth";
import { handleListFiles, handlePutFile, handleUploadUrl } from "../../lib/server/routes/files";
import { closePools } from "../../lib/server/db/scope";
import { syncPdfs } from "../../lib/store/pdf-sync";
import { createTestDb, dbEnabled, type TestDb } from "./harness";

const HOST = "localhost:3000";
let db: TestDb, cookie = "";
describe.skipIf(!dbEnabled)("no cloud PDF storage (SCHOLARA_OBJECT_STORE=none)", () => {
  beforeAll(async () => {
    process.env.SCHOLARA_OBJECT_STORE = "none";
    db = await createTestDb();
    const u = (role: string) => { const x = new URL(db.ownerUrl); x.username = role; return x.toString(); };
    process.env.SCHOLARA_DATABASE_URL_APP = u("scholara_app");
    process.env.SCHOLARA_DATABASE_URL_AUTH = u("scholara_auth");
    const r = await handleSignUp(new Request(`http://${HOST}/api/auth/signup`, { method: "POST", headers: { host: HOST, "content-type": "application/json" }, body: JSON.stringify({ email: "n@example.com", password: "a long enough password" }) }));
    cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
  });
  afterAll(async () => { delete process.env.SCHOLARA_OBJECT_STORE; await closePools(); await db?.drop(); });

  it("reports storage as unavailable and refuses uploads with a clear 501", async () => {
    const list = await (await handleListFiles(new Request(`http://${HOST}/api/files`, { headers: { host: HOST, cookie } }))).json();
    expect(list.storage).toBe("unavailable");
    const up = await handleUploadUrl(new Request(`http://${HOST}/api/files/x/upload-url`, { method: "POST", headers: { host: HOST, cookie, "content-type": "application/json" }, body: "{}" }), "x");
    expect(up.status).toBe(501);
    expect((await up.json()).error.code).toBe("storage_unavailable");
    const put = await handlePutFile(new Request(`http://${HOST}/api/files/x`, { method: "PUT", headers: { host: HOST, cookie, "content-type": "application/pdf" }, body: "%PDF-1" }), "x");
    expect(put.status).toBe(501);
  });
  it("the sync client treats it as normal: nothing uploaded, nothing reported as a problem", async () => {
    let uploads = 0;
    const r = await syncPdfs({ list: async () => ({ ok: true, value: { files: [], usedBytes: 0, quotaBytes: 1, storage: "unavailable" } }), pushMeta: async () => ({ ok: true, value: {} }), upload: async () => { uploads++; return { ok: true, value: {} }; }, download: async () => ({ ok: false, status: 404, code: "x", message: "x" }), remove: async () => ({ ok: true, value: {} }) },
      { list: async () => [{ id: "a", sourceId: "S", filename: "a.pdf", size: 1, hash: "h", pageCount: 1, importedAt: 1, extraction: { status: "pending", updatedAt: 1 } } as never], bytes: async () => new ArrayBuffer(1), add: async () => {}, remove: async () => {} }, {}, async () => "h", 1);
    expect(r.storageUnavailable).toBe(true);
    expect(r.problems).toEqual([]);
    expect(uploads).toBe(0);
  });
});
