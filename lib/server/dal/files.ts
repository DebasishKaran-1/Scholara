import "server-only";
import type { UserDb } from "../db/scope";

/** PDF file records: lookups and bookkeeping for the object store. Bytes never pass through the database. */

export interface PdfRecord {
  id: string;
  sourceId: string;
  filename: string;
  size: number;
  sha256: string;
  pageCount: number;
  importedAt: number;
  extraction: unknown;
  hasObject: boolean;
  updatedAt: number;
  deletedAt?: number;
}
type Row = Record<string, unknown>;
const rec = (r: Row): PdfRecord => ({
  id: String(r.id), sourceId: String(r.source_id), filename: String(r.filename), size: Number(r.size), sha256: String(r.sha256), pageCount: Number(r.page_count),
  importedAt: Number(r.imported_at), extraction: r.extraction, hasObject: r.object_key != null, updatedAt: Number(r.updated_at),
  ...(r.deleted_at != null ? { deletedAt: Number(r.deleted_at) } : {}),
});

export async function listPdfs(db: UserDb): Promise<PdfRecord[]> {
  return (await db.query(`select * from pdf_files order by imported_at, id`)).map(rec);
}
export async function getPdf(db: UserDb, id: string): Promise<PdfRecord | undefined> {
  const r = (await db.query(`select * from pdf_files where id = $1`, [id]))[0];
  return r ? rec(r) : undefined;
}
/** Bytes held for this user: live records that have an uploaded object. */
export async function usedBytes(db: UserDb): Promise<number> {
  return Number((await db.query<{ n: string | null }>(`select coalesce(sum(size),0) as n from pdf_files where object_key is not null and deleted_at is null`))[0].n);
}
export async function markUploaded(db: UserDb, id: string, key: string, now: number): Promise<void> {
  await db.query(`update pdf_files set object_key = $2, updated_at = greatest(updated_at, $3) where id = $1`, [id, key, now]);
}
export async function markRemoved(db: UserDb, id: string, now: number): Promise<boolean> {
  return (await db.query(`update pdf_files set object_key = null, deleted_at = $2, updated_at = $2 where id = $1 returning id`, [id, now])).length > 0;
}
