import { describe, expect, it } from "vitest";
import { syncPdfs, type PdfSyncApi, type PdfSyncLocal, type ServerPdf } from "../lib/store/pdf-sync";
import type { PdfFile } from "../lib/types";

const T = 1_700_000_000_000;
const hashOf = async (b: Uint8Array) => `h${b.length}`;
const bytes = (n: number) => new Uint8Array(n).fill(1).buffer as ArrayBuffer;
const file = (id: string, n = 4): PdfFile => ({ id, sourceId: "S1", filename: `${id}.pdf`, size: n, hash: `h${n}`, pageCount: 1, importedAt: T, extraction: { status: "done", updatedAt: T } });
const srv = (id: string, over: Partial<ServerPdf> = {}, n = 4): ServerPdf => ({ id, sourceId: "S1", filename: `${id}.pdf`, size: n, sha256: `h${n}`, pageCount: 1, importedAt: T, hasObject: true, ...over });

function rig(local: PdfFile[], server: ServerPdf[], opts: { quota?: boolean; corrupt?: boolean; down?: boolean } = {}) {
  const store = new Map(local.map((f) => [f.id, bytes(f.size)]));
  const files = [...local];
  const calls: string[] = [];
  const remote = new Map(server.map((s) => [s.id, s]));
  const api: PdfSyncApi = {
    list: async () => (opts.down ? { ok: false, status: 0, code: "network", message: "offline" } : { ok: true, value: { files: [...remote.values()], usedBytes: 0, quotaBytes: 1 } }),
    pushMeta: async (l) => { calls.push("meta"); for (const f of l.pdfFiles) remote.set(f.id, srv(f.id, { hasObject: false }, f.size)); return { ok: true, value: {} }; },
    upload: async (id) => { if (opts.quota) return { ok: false, status: 413, code: "quota", message: "full" }; calls.push(`up:${id}`); remote.set(id, { ...remote.get(id)!, hasObject: true, deletedAt: undefined }); return { ok: true, value: {} }; },
    download: async (id) => { calls.push(`down:${id}`); return { ok: true, value: opts.corrupt ? bytes(1) : bytes(remote.get(id)!.size) }; },
    remove: async (id) => { calls.push(`rm:${id}`); remote.set(id, { ...remote.get(id)!, deletedAt: T, hasObject: false }); return { ok: true, value: {} }; },
  };
  const loc: PdfSyncLocal = {
    list: async () => [...files],
    bytes: async (id) => store.get(id),
    add: async (f, b) => { files.push(f); store.set(f.id, b); },
    remove: async (id) => { files.splice(files.findIndex((f) => f.id === id), 1); store.delete(id); },
  };
  return { api, loc, files, calls, remote };
}

describe("pdf sync rules", () => {
  it("uploads a file that exists only here: details first, then bytes", async () => {
    const r = rig([file("a")], []);
    const out = await syncPdfs(r.api, r.loc, {}, hashOf, T);
    expect(r.calls).toEqual(["meta", "up:a"]);
    expect(out).toMatchObject({ uploaded: 1, known: { a: "h4" } });
  });
  it("downloads a file that exists only there, verifies it, and asks for text to be read", async () => {
    const r = rig([], [srv("b")]);
    const out = await syncPdfs(r.api, r.loc, {}, hashOf, T);
    expect(out.downloaded).toBe(1);
    expect(r.files[0]).toMatchObject({ id: "b", sourceId: "S1", hash: "h4", extraction: { status: "pending" } });
  });
  it("stores nothing that arrives with the wrong contents", async () => {
    const r = rig([], [srv("b")], { corrupt: true });
    const out = await syncPdfs(r.api, r.loc, {}, hashOf, T);
    expect(r.files).toEqual([]);
    expect(out.problems.join()).toMatch(/did not arrive intact/);
    expect(out.known).toEqual({});
  });
  it("a file deleted here (known before) is deleted there; deleted there and known is deleted here", async () => {
    const gone = rig([], [srv("c")]);
    expect((await syncPdfs(gone.api, gone.loc, { c: "h4" }, hashOf, T)).removedThere).toBe(1);
    expect(gone.calls).toEqual(["rm:c"]);
    const theirs = rig([file("d")], [srv("d", { deletedAt: T, hasObject: false })]);
    const out = await syncPdfs(theirs.api, theirs.loc, { d: "h4" }, hashOf, T);
    expect(out.removedHere).toBe(1);
    expect(theirs.files).toEqual([]);
  });
  it("never deletes a file it has not seen on both sides: deleted there but never synced here is uploaded again", async () => {
    const r = rig([file("e")], [srv("e", { deletedAt: T, hasObject: false })]);
    const out = await syncPdfs(r.api, r.loc, {}, hashOf, T + 1);
    expect(r.files.map((f) => f.id)).toEqual(["e"]);
    expect(out.uploaded).toBe(1);
  });
  it("same id with different contents on the two sides changes neither", async () => {
    const r = rig([file("f", 4)], [srv("f", {}, 9)]);
    const out = await syncPdfs(r.api, r.loc, {}, hashOf, T);
    expect(r.calls).toEqual([]);
    expect(out.problems.join()).toMatch(/differs/);
  });
  it("a full allowance stops uploads but keeps the file here and reports it", async () => {
    const r = rig([file("g"), file("h")], [], { quota: true });
    const out = await syncPdfs(r.api, r.loc, {}, hashOf, T);
    expect(out).toMatchObject({ quotaReached: true, uploaded: 0, known: {} });
    expect(r.files).toHaveLength(2);
  });
  it("offline changes nothing and says so; a second pass with nothing to do makes no calls", async () => {
    const r = rig([file("i")], [], { down: true });
    expect(await syncPdfs(r.api, r.loc, {}, hashOf, T)).toMatchObject({ offline: true, uploaded: 0 });
    const ok = rig([file("j")], [srv("j")]);
    const out = await syncPdfs(ok.api, ok.loc, {}, hashOf, T);
    expect(ok.calls).toEqual([]);
    expect(out.known).toEqual({ j: "h4" });
  });
});
