import "server-only";
import { createHash } from "node:crypto";
import { getPdf, listPdfs, markRemoved, markUploaded, usedBytes } from "../dal/files";
import { getAppPool, getAuthPool, withUser } from "../db/scope";
import { checkRequest, fail, json, requireAccount, guard } from "../http";
import { storageEnabled, getObjectStore, isFileId, pdfKey } from "../objects/store";
import { hit } from "../rate-limit";

/** File routes (M6-E). Same-origin, session only, owner only. The key is built from the session's user id, never from the request. */

export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const quotaBytes = (): number => Math.max(1, Number(process.env.SCHOLARA_USER_QUOTA_MB ?? 500)) * 1024 * 1024;

async function limited(account: string, bucket: string, max: number): Promise<Response | null> {
  const r = await hit(getAuthPool(), `${bucket}:${account}`, 60_000, max);
  return r.allowed ? null : fail(429, "rate_limited", "Too many requests. Try again shortly.", { "retry-after": String(r.retryAfterSeconds) });
}

/** Reads at most `max` bytes. Returns null when the body is larger, without buffering the rest. */
async function readCapped(request: Request, max: number): Promise<Uint8Array | null> {
  if (Number(request.headers.get("content-length") ?? "0") > max) return null;
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel(); return null; }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.byteLength; }
  return out;
}
const isPdf = (b: Uint8Array) => new TextDecoder("latin1").decode(b.subarray(0, 1024)).includes("%PDF-");

async function handleListFilesImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request);
  if (denied) return denied;
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  const { files, used } = await withUser(getAppPool(), s.account.id, async (db) => ({ files: await listPdfs(db), used: await usedBytes(db) }));
  return json(200, { files, usedBytes: used, quotaBytes: quotaBytes(), storage: storageEnabled() ? "available" : "unavailable" });
}

async function handlePutFileImpl(request: Request, id: string): Promise<Response> {
  const denied = checkRequest(request, { type: "application/pdf" });
  if (denied) return denied;
  if (!storageEnabled()) return fail(501, "storage_unavailable", "Cloud PDF storage is not enabled on this server. Your PDFs stay on this device.");
  if (!isFileId(id)) return fail(400, "bad_request", "Invalid file id.");
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  const slow = await limited(s.account.id, "upload", 60);
  if (slow) return slow;
  const record = await withUser(getAppPool(), s.account.id, async (db) => ({ rec: await getPdf(db, id), used: await usedBytes(db) }));
  if (!record.rec || record.rec.deletedAt !== undefined) return fail(404, "not_found", "Sync this file's details before uploading it.");
  const rec = record.rec;
  if (rec.size > MAX_FILE_BYTES) return fail(413, "too_large", "Files are limited to 50 MB.");
  const already = rec.hasObject ? rec.size : 0;
  if (record.used - already + rec.size > quotaBytes()) return fail(413, "quota", "This upload would exceed your storage allowance.");
  const bytes = await readCapped(request, rec.size);
  if (!bytes) return fail(413, "too_large", "The file is larger than its recorded size.");
  if (bytes.byteLength !== rec.size) return fail(422, "size_mismatch", "The file's size does not match its record.");
  if (!isPdf(bytes)) return fail(422, "not_pdf", "That is not a PDF file.");
  if (createHash("sha256").update(bytes).digest("hex") !== rec.sha256) return fail(422, "hash_mismatch", "The file's contents do not match its record (SHA-256).");
  const key = pdfKey(s.account.id, id);
  await getObjectStore().put(key, bytes);
  await withUser(getAppPool(), s.account.id, (db) => markUploaded(db, id, key, Date.now()));
  return json(200, { ok: true, size: rec.size });
}

async function handleGetFileImpl(request: Request, id: string): Promise<Response> {
  const denied = checkRequest(request);
  if (denied) return denied;
  if (!isFileId(id)) return fail(400, "bad_request", "Invalid file id.");
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  const slow = await limited(s.account.id, "download", 240);
  if (slow) return slow;
  const rec = await withUser(getAppPool(), s.account.id, (db) => getPdf(db, id));
  if (!rec || rec.deletedAt !== undefined || !rec.hasObject) return fail(404, "not_found", "That file is not stored in your account.");
  const bytes = await getObjectStore().get(pdfKey(s.account.id, id));
  if (!bytes) return fail(404, "not_found", "That file is not stored in your account.");
  return new Response(bytes as BodyInit, {
    status: 200,
    headers: {
      "content-type": "application/pdf",
      "content-length": String(bytes.byteLength),
      "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(rec.filename).replace(/['()]/g, escape)}`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "private, no-store",
      "x-file-sha256": rec.sha256,
    },
  });
}

/** Removes the stored bytes and marks the record deleted (so other devices remove their copies). */
async function handleDeleteFileImpl(request: Request, id: string): Promise<Response> {
  const denied = checkRequest(request);
  if (denied) return denied;
  if (!isFileId(id)) return fail(400, "bad_request", "Invalid file id.");
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  const found = await withUser(getAppPool(), s.account.id, (db) => markRemoved(db, id, Date.now()));
  if (!found) return fail(404, "not_found", "That file is not in your account.");
  await getObjectStore().delete(pdfKey(s.account.id, id));
  return json(200, { ok: true });
}

/* ---------- signed (direct-to-storage) flow ---------- */

const SIGNED_TTL_SECONDS = 300;

/** Checks an upload may start: record exists, is live, size and allowance. Returns the record or a Response. */
async function uploadPreflight(request: Request, id: string) {
  const denied = checkRequest(request);
  if (denied) return denied;
  if (!storageEnabled()) return fail(501, "storage_unavailable", "Cloud PDF storage is not enabled on this server. Your PDFs stay on this device.");
  if (!isFileId(id)) return fail(400, "bad_request", "Invalid file id.");
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  const slow = await limited(s.account.id, "upload", 60);
  if (slow) return slow;
  const { rec, used } = await withUser(getAppPool(), s.account.id, async (db) => ({ rec: await getPdf(db, id), used: await usedBytes(db) }));
  if (!rec || rec.deletedAt !== undefined) return fail(404, "not_found", "Sync this file's details before uploading it.");
  if (rec.size > MAX_FILE_BYTES) return fail(413, "too_large", "Files are limited to 50 MB.");
  if (used - (rec.hasObject ? rec.size : 0) + rec.size > quotaBytes()) return fail(413, "quota", "This upload would exceed your storage allowance.");
  return { account: s.account, rec };
}

/** Where to send the bytes. "signed": a one-object, one-method URL valid for five minutes; "direct": PUT them to this server. */
async function handleUploadUrlImpl(request: Request, id: string): Promise<Response> {
  const p = await uploadPreflight(request, id);
  if (p instanceof Response) return p;
  const store = getObjectStore();
  if (!store.presign) return json(200, { mode: "direct" });
  const key = pdfKey(p.account.id, id);
  const headers = { "content-type": "application/pdf", "content-length": String(p.rec.size) };
  const signed = store.presign({ method: "PUT", key, ttlSeconds: SIGNED_TTL_SECONDS, headers });
  return json(200, { mode: "signed", url: signed.url, headers: signed.headers, expiresAt: signed.expiresAt, size: p.rec.size });
}

/** Called after a signed upload. Reads the stored object back and accepts it only if size, PDF header and SHA-256 match the record. */
async function handleCompleteUploadImpl(request: Request, id: string): Promise<Response> {
  const p = await uploadPreflight(request, id);
  if (p instanceof Response) return p;
  const store = getObjectStore();
  const key = pdfKey(p.account.id, id);
  const bytes = await store.get(key);
  if (!bytes) return fail(404, "not_found", "The upload did not arrive. Try again.");
  const bad = bytes.byteLength !== p.rec.size ? "size_mismatch" : !isPdf(bytes) ? "not_pdf" : createHash("sha256").update(bytes).digest("hex") !== p.rec.sha256 ? "hash_mismatch" : null;
  if (bad) {
    await store.delete(key); // never keep an object that does not match its record
    return fail(422, bad, bad === "hash_mismatch" ? "The file's contents do not match its record (SHA-256)." : bad === "size_mismatch" ? "The file's size does not match its record." : "That is not a PDF file.");
  }
  await withUser(getAppPool(), p.account.id, (db) => markUploaded(db, id, key, Date.now()));
  return json(200, { ok: true, size: p.rec.size });
}

async function handleDownloadUrlImpl(request: Request, id: string): Promise<Response> {
  const denied = checkRequest(request);
  if (denied) return denied;
  if (!isFileId(id)) return fail(400, "bad_request", "Invalid file id.");
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  const slow = await limited(s.account.id, "download", 240);
  if (slow) return slow;
  const rec = await withUser(getAppPool(), s.account.id, (db) => getPdf(db, id));
  if (!rec || rec.deletedAt !== undefined || !rec.hasObject) return fail(404, "not_found", "That file is not stored in your account.");
  const store = getObjectStore();
  if (!store.presign) return json(200, { mode: "direct" });
  const signed = store.presign({ method: "GET", key: pdfKey(s.account.id, id), ttlSeconds: 120 });
  return json(200, { mode: "signed", url: signed.url, expiresAt: signed.expiresAt, sha256: rec.sha256, size: rec.size });
}

export const handleListFiles = guard(handleListFilesImpl);
export const handlePutFile = guard(handlePutFileImpl);
export const handleGetFile = guard(handleGetFileImpl);
export const handleDeleteFile = guard(handleDeleteFileImpl);
export const handleUploadUrl = guard(handleUploadUrlImpl);
export const handleCompleteUpload = guard(handleCompleteUploadImpl);
export const handleDownloadUrl = guard(handleDownloadUrlImpl);
