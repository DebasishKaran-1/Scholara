import type { PdfFile } from "../types";
import type { WireLibrary } from "../sync/wire";
import type { ApiResult } from "./cloud-client";

/**
 * Keeps PDF files in step with the account (M6-E client). Records (metadata) travel through the normal push; the bytes go to the
 * file routes, which check the size and SHA-256 against the record. Downloaded bytes are verified here too before they are stored.
 * Extracted text is never uploaded: a device that receives a file reads its text itself, so the text always matches the bytes.
 *
 * `known` is what the previous pass agreed on (file id -> sha256). It is how "deleted here" is told apart from "never uploaded".
 * Rules: present here only -> upload. Present there only -> download. Known and now gone here -> delete there. Known and
 * deleted there -> delete here. Not known and deleted there but present here -> upload again (nothing is deleted without having
 * been seen on both sides).
 */

export interface ServerPdf {
  id: string;
  sourceId: string;
  filename: string;
  size: number;
  sha256: string;
  pageCount: number;
  importedAt: number;
  hasObject: boolean;
  deletedAt?: number;
}
export interface PdfSyncApi {
  list(): Promise<ApiResult<{ files: ServerPdf[]; usedBytes: number; quotaBytes: number; storage?: "available" | "unavailable" }>>;
  pushMeta(lib: Pick<WireLibrary, "pdfFiles">): Promise<ApiResult<unknown>>;
  upload(id: string, bytes: ArrayBuffer): Promise<ApiResult<unknown>>;
  download(id: string): Promise<ApiResult<ArrayBuffer>>;
  remove(id: string): Promise<ApiResult<unknown>>;
}
export interface PdfSyncLocal {
  list(): Promise<PdfFile[]>;
  bytes(id: string): Promise<ArrayBuffer | undefined>;
  /** Stores the file and starts reading its text. */
  add(file: PdfFile, bytes: ArrayBuffer): Promise<void>;
  remove(id: string): Promise<void>;
}
export interface PdfSyncResult {
  known: Record<string, string>;
  uploaded: number;
  downloaded: number;
  removedHere: number;
  removedThere: number;
  problems: string[];
  /** The account's storage allowance stopped an upload. */
  quotaReached: boolean;
  /** The request never reached the server. */
  offline: boolean;
  unauthorized: boolean;
  /** The server has no cloud PDF storage (by design on some free hosts): files stay on each device and nothing is reported as a problem. */
  storageUnavailable: boolean;
}

export async function syncPdfs(api: PdfSyncApi, local: PdfSyncLocal, known: Record<string, string>, sha256: (b: Uint8Array) => Promise<string>, now: number): Promise<PdfSyncResult> {
  const out: PdfSyncResult = { known: { ...known }, uploaded: 0, downloaded: 0, removedHere: 0, removedThere: 0, problems: [], quotaReached: false, offline: false, unauthorized: false, storageUnavailable: false };
  const listed = await api.list();
  if (!listed.ok) {
    out.offline = listed.status === 0;
    out.unauthorized = listed.status === 401;
    out.problems.push(listed.message);
    return out;
  }
  if (listed.value.storage === "unavailable") { out.storageUnavailable = true; return out; }
  const here = await local.list();
  const there = new Map(listed.value.files.map((f) => [f.id, f]));
  const hereIds = new Set(here.map((f) => f.id));

  const fail = (r: Extract<ApiResult<unknown>, { ok: false }>, what: string): boolean => {
    out.problems.push(`${what}: ${r.message}`);
    if (r.status === 0) out.offline = true;
    if (r.status === 401) out.unauthorized = true;
    return r.status === 0 || r.status === 401;
  };

  for (const f of here) {
    const s = there.get(f.id);
    if (s?.deletedAt !== undefined && out.known[f.id]) {
      await local.remove(f.id);
      delete out.known[f.id];
      out.removedHere++;
      continue;
    }
    if (s && s.deletedAt === undefined && s.hasObject) {
      if (s.sha256 === f.hash) out.known[f.id] = f.hash;
      else out.problems.push(`“${f.filename}” differs from the copy in your account (same id, different contents). Neither was changed.`);
      continue;
    }
    if (out.quotaReached) continue;
    const bytes = await local.bytes(f.id);
    if (!bytes) continue; // the record is here but the bytes are not: nothing to upload
    if (!s || s.deletedAt !== undefined) {
      const meta = await api.pushMeta({ pdfFiles: [{ ...f, updatedAt: now }] });
      if (!meta.ok) { if (fail(meta, `details of “${f.filename}”`)) return out; continue; }
    }
    const up = await api.upload(f.id, bytes);
    if (up.ok) { out.known[f.id] = f.hash; out.uploaded++; continue; }
    if (up.code === "quota") { out.quotaReached = true; out.problems.push("Your account's storage allowance is full. Remaining files stay on this device only."); continue; }
    if (fail(up, `uploading “${f.filename}”`)) return out;
  }

  for (const [id, s] of there) {
    if (hereIds.has(id) || s.deletedAt !== undefined) {
      if (s.deletedAt !== undefined) delete out.known[id];
      continue;
    }
    if (out.known[id]) {
      const r = await api.remove(id);
      if (r.ok || r.status === 404) { delete out.known[id]; out.removedThere++; } else if (fail(r, `removing “${s.filename}”`)) return out;
      continue;
    }
    if (!s.hasObject) continue; // a record whose bytes are on another device that has not uploaded them yet
    const dl = await api.download(id);
    if (!dl.ok) { if (fail(dl, `downloading “${s.filename}”`)) return out; continue; }
    const hash = await sha256(new Uint8Array(dl.value));
    if (hash !== s.sha256 || dl.value.byteLength !== s.size) { out.problems.push(`“${s.filename}” did not arrive intact and was not stored.`); continue; }
    await local.add({ id, sourceId: s.sourceId, filename: s.filename, size: s.size, hash: s.sha256, pageCount: s.pageCount, importedAt: s.importedAt, extraction: { status: "pending", updatedAt: now } }, dl.value);
    out.known[id] = s.sha256;
    out.downloaded++;
  }
  return out;
}
