import "server-only";
import type { UserDb } from "../db/scope";
import { sanitizeHtml } from "../html-sanitize";
import { emptyWire, WIRE_KEYS, type DocumentConflict, type ImportReport, type PullResult, type PushResult, type WireDocument, type WireLibrary } from "../../sync/wire";

/**
 * Library data access (roadmap 3.5). Every function takes a UserDb, which only `withUser` can create, so every query runs with the
 * verified user's row-level security in force. Queries never filter by a user id taken from a request: they do not need to, and
 * the isolation test suite proves a forged id reads and writes nothing.
 *
 * Writes follow the sync rules of roadmap 3.9: last write wins per record on `updated_at`; documents use optimistic concurrency
 * and keep both versions; deletes are tombstones; document HTML is sanitised on the way in.
 */

type Row = Record<string, unknown>;
const n = (v: unknown): number | undefined => (v === null || v === undefined ? undefined : Number(v));
const s = (v: unknown): string | undefined => (v === null || v === undefined ? undefined : String(v));
const opt = <T,>(k: string, v: T | undefined): Record<string, T> => (v === undefined ? {} : { [k]: v });

const COUNT_KEYS = WIRE_KEYS;
const zero = () => Object.fromEntries(COUNT_KEYS.map((k) => [k, 0])) as Record<keyof WireLibrary, number>;

/* ---------- row <-> wire ---------- */

const project = (r: Row) => ({ id: String(r.id), name: String(r.name), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), ...opt("deletedAt", n(r.deleted_at)), rev: Number(r.rev) });
const document = (r: Row): WireDocument => ({ id: String(r.id), projectId: String(r.project_id), title: String(r.title), content: String(r.content), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), ...opt("deletedAt", n(r.deleted_at)), rev: Number(r.rev) });
const source = (r: Row) => ({
  id: String(r.id), type: r.type as never, title: String(r.title), authors: r.authors as never,
  ...opt("containerTitle", s(r.container_title)), ...opt("year", n(r.year)), ...opt("doi", s(r.doi)), ...opt("url", s(r.url)), ...opt("abstract", s(r.abstract)),
  ...opt("volume", s(r.volume)), ...opt("issue", s(r.issue)), ...opt("pages", s(r.pages)), ...opt("pageCount", n(r.page_count)), ...opt("publisher", s(r.publisher)),
  createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), ...opt("deletedAt", n(r.deleted_at)), rev: Number(r.rev),
});
const attachment = (r: Row) => ({ documentId: String(r.document_id), sourceId: String(r.source_id), addedAt: Number(r.added_at), ...opt("deletedAt", n(r.deleted_at)), rev: Number(r.rev) });
const evidence = (r: Row) => ({
  id: String(r.id), sourceId: String(r.source_id), type: r.type as never, excerpt: String(r.excerpt), notes: String(r.notes),
  ...opt("pages", s(r.pages)), ...opt("section", s(r.section)), ...opt("location", s(r.location)),
  ...(r.pdf_file_id ? { pdf: { fileId: String(r.pdf_file_id), page: Number(r.pdf_page ?? 1) } } : {}),
  tags: (r.tags as string[]) ?? [], origin: r.origin as never, createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), ...opt("deletedAt", n(r.deleted_at)), rev: Number(r.rev),
});
const evidenceLink = (r: Row) => ({ documentId: String(r.document_id), evidenceId: String(r.evidence_id), addedAt: Number(r.added_at), ...opt("deletedAt", n(r.deleted_at)), rev: Number(r.rev) });
const pdfFile = (r: Row) => ({
  id: String(r.id), sourceId: String(r.source_id), filename: String(r.filename), size: Number(r.size), hash: String(r.sha256), pageCount: Number(r.page_count), importedAt: Number(r.imported_at),
  extraction: r.extraction as never, updatedAt: Number(r.updated_at), ...opt("objectKey", s(r.object_key)), ...opt("deletedAt", n(r.deleted_at)), rev: Number(r.rev),
});

/* ---------- pull ---------- */

/** Everything that changed after revision `since`, tombstones included, with the highest revision seen. */
export async function pull(db: UserDb, since: number): Promise<PullResult> {
  const q = (table: string) => db.query(`select * from ${table} where rev > $1 order by rev`, [since]);
  const p = await q("projects"), d = await q("documents"), so = await q("sources"), a = await q("document_sources"), e = await q("evidence"), l = await q("document_evidence"), f = await q("pdf_files");
  const out: PullResult = { projects: p.map(project), documents: d.map(document), sources: so.map(source), attachments: a.map(attachment), evidence: e.map(evidence), evidenceLinks: l.map(evidenceLink), pdfFiles: f.map(pdfFile), cursor: since };
  for (const k of COUNT_KEYS) for (const r of out[k] as { rev?: number }[]) out.cursor = Math.max(out.cursor, r.rev ?? 0);
  return out;
}

/* ---------- upserts ---------- */

/** Runs an upsert and reports whether the row was inserted, updated, or left alone (the WHERE clause did not match). */
async function upsert(db: UserDb, text: string, params: unknown[]): Promise<"created" | "updated" | "unchanged"> {
  const rows = await db.query<{ inserted: boolean }>(`${text} returning (xmax = 0) as inserted`, params);
  return rows.length === 0 ? "unchanged" : rows[0].inserted ? "created" : "updated";
}

const LWW = (t: string) => `where ${t}.updated_at <= excluded.updated_at`;

async function upsertProject(db: UserDb, p: WireLibrary["projects"][number], batch: string | null) {
  return upsert(db, `insert into projects (user_id, id, name, created_at, updated_at, deleted_at, created_batch) values ($1,$2,$3,$4,$5,$6,$7)
    on conflict (user_id, id) do update set name = excluded.name, updated_at = excluded.updated_at, deleted_at = excluded.deleted_at ${LWW("projects")}
    and (projects.name, projects.updated_at, projects.deleted_at) is distinct from (excluded.name, excluded.updated_at, excluded.deleted_at)`,
    [db.userId, p.id, p.name, p.createdAt, p.updatedAt, p.deletedAt ?? null, batch]);
}

async function upsertSource(db: UserDb, x: WireLibrary["sources"][number], batch: string | null) {
  return upsert(db, `insert into sources (user_id, id, type, title, authors, container_title, year, doi, url, abstract, volume, issue, pages, page_count, publisher, created_at, updated_at, deleted_at, created_batch)
    values ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
    on conflict (user_id, id) do update set type=excluded.type, title=excluded.title, authors=excluded.authors, container_title=excluded.container_title, year=excluded.year, doi=excluded.doi, url=excluded.url,
      abstract=excluded.abstract, volume=excluded.volume, issue=excluded.issue, pages=excluded.pages, page_count=excluded.page_count, publisher=excluded.publisher, updated_at=excluded.updated_at, deleted_at=excluded.deleted_at
    ${LWW("sources")} and (sources.type, sources.title, sources.authors, sources.container_title, sources.year, sources.doi, sources.url, sources.abstract, sources.volume, sources.issue, sources.pages, sources.page_count, sources.publisher, sources.updated_at, sources.deleted_at)
      is distinct from (excluded.type, excluded.title, excluded.authors, excluded.container_title, excluded.year, excluded.doi, excluded.url, excluded.abstract, excluded.volume, excluded.issue, excluded.pages, excluded.page_count, excluded.publisher, excluded.updated_at, excluded.deleted_at)`,
    [db.userId, x.id, x.type, x.title, JSON.stringify(x.authors), x.containerTitle ?? null, x.year ?? null, x.doi ?? null, x.url ?? null, x.abstract ?? null, x.volume ?? null, x.issue ?? null, x.pages ?? null, x.pageCount ?? null, x.publisher ?? null, x.createdAt, x.updatedAt, x.deletedAt ?? null, batch]);
}

async function upsertEvidence(db: UserDb, e: WireLibrary["evidence"][number], batch: string | null) {
  return upsert(db, `insert into evidence (user_id, id, source_id, type, excerpt, notes, pages, section, location, pdf_file_id, pdf_page, tags, origin, created_at, updated_at, deleted_at, created_batch)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
    on conflict (user_id, id) do update set source_id=excluded.source_id, type=excluded.type, excerpt=excluded.excerpt, notes=excluded.notes, pages=excluded.pages, section=excluded.section, location=excluded.location,
      pdf_file_id=excluded.pdf_file_id, pdf_page=excluded.pdf_page, tags=excluded.tags, origin=excluded.origin, updated_at=excluded.updated_at, deleted_at=excluded.deleted_at
    ${LWW("evidence")} and (evidence.source_id, evidence.type, evidence.excerpt, evidence.notes, evidence.pages, evidence.section, evidence.location, evidence.pdf_file_id, evidence.pdf_page, evidence.tags, evidence.origin, evidence.updated_at, evidence.deleted_at)
      is distinct from (excluded.source_id, excluded.type, excluded.excerpt, excluded.notes, excluded.pages, excluded.section, excluded.location, excluded.pdf_file_id, excluded.pdf_page, excluded.tags, excluded.origin, excluded.updated_at, excluded.deleted_at)`,
    [db.userId, e.id, e.sourceId, e.type, e.excerpt, e.notes, e.pages ?? null, e.section ?? null, e.location ?? null, e.pdf?.fileId ?? null, e.pdf?.page ?? null, e.tags, e.origin, e.createdAt, e.updatedAt, e.deletedAt ?? null, batch]);
}

async function upsertLink(db: UserDb, table: "document_sources" | "document_evidence", col: "source_id" | "evidence_id", documentId: string, other: string, addedAt: number, deletedAt: number | undefined, batch: string | null) {
  // Links have no updated_at: the later of added_at and deleted_at decides, so a re-attach after a removal wins and an old tombstone does not undo a newer attach.
  return upsert(db, `insert into ${table} (user_id, document_id, ${col}, added_at, deleted_at, created_batch) values ($1,$2,$3,$4,$5,$6)
    on conflict (user_id, document_id, ${col}) do update set added_at = excluded.added_at, deleted_at = excluded.deleted_at
    where (${table}.deleted_at is distinct from excluded.deleted_at or ${table}.added_at is distinct from excluded.added_at)
      and greatest(excluded.added_at, coalesce(excluded.deleted_at, 0)) >= greatest(${table}.added_at, coalesce(${table}.deleted_at, 0))`,
    [db.userId, documentId, other, addedAt, deletedAt ?? null, batch]);
}

async function upsertPdf(db: UserDb, f: WireLibrary["pdfFiles"][number], batch: string | null) {
  const updatedAt = f.updatedAt ?? f.importedAt;
  return upsert(db, `insert into pdf_files (user_id, id, source_id, filename, size, sha256, page_count, imported_at, extraction, object_key, updated_at, deleted_at, created_batch)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13)
    on conflict (user_id, id) do update set filename=excluded.filename, extraction=excluded.extraction, object_key=coalesce(excluded.object_key, pdf_files.object_key), updated_at=excluded.updated_at, deleted_at=excluded.deleted_at
    ${LWW("pdf_files")} and (pdf_files.filename, pdf_files.extraction, pdf_files.updated_at, pdf_files.deleted_at) is distinct from (excluded.filename, excluded.extraction, excluded.updated_at, excluded.deleted_at)`,
    [db.userId, f.id, f.sourceId, f.filename, f.size, f.hash, f.pageCount, f.importedAt, JSON.stringify(f.extraction), f.objectKey ?? null, updatedAt, f.deletedAt ?? null, batch]);
}

async function insertDocument(db: UserDb, d: WireDocument, batch: string | null) {
  await db.query(`insert into documents (user_id, id, project_id, title, content, created_at, updated_at, deleted_at, created_batch) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [db.userId, d.id, d.projectId, d.title, sanitizeHtml(d.content), d.createdAt, d.updatedAt, d.deletedAt ?? null, batch]);
}

/* ---------- push ---------- */

/** Documents may only reference a project the user has; a missing project is created as a placeholder so a push is never half-applied. */
async function ensureProject(db: UserDb, id: string, at: number, batch: string | null) {
  await db.query(`insert into projects (user_id, id, name, created_at, updated_at, created_batch) values ($1,$2,'Untitled project',$3,$3,$4) on conflict do nothing`, [db.userId, id, at, batch]);
}

export async function push(db: UserDb, lib: WireLibrary): Promise<PushResult> {
  const applied = zero();
  const conflicts: DocumentConflict[] = [];
  const count = (k: keyof WireLibrary, r: string) => {
    if (r !== "unchanged") applied[k]++;
  };
  for (const p of lib.projects) count("projects", await upsertProject(db, p, null));
  for (const d of lib.documents) {
    await ensureProject(db, d.projectId, d.createdAt, null);
    const cur = (await db.query(`select * from documents where id = $1 for update`, [d.id]))[0];
    if (!cur) {
      await insertDocument(db, d, null);
      applied.documents++;
      continue;
    }
    const server = document(cur);
    if (d.baseRev !== undefined && d.baseRev !== server.rev) {
      const same = server.content === sanitizeHtml(d.content) && server.title === d.title && server.deletedAt === d.deletedAt;
      if (!same) {
        conflicts.push({ id: d.id, server });
        continue;
      }
    }
    if (d.baseRev === undefined && server.updatedAt > d.updatedAt) {
      conflicts.push({ id: d.id, server });
      continue;
    }
    const r = await db.query(`update documents set project_id=$2, title=$3, content=$4, updated_at=$5, deleted_at=$6 where id=$1 and (project_id, title, content, updated_at, deleted_at) is distinct from ($2,$3,$4,$5,$6) returning id`,
      [d.id, d.projectId, d.title, sanitizeHtml(d.content), d.updatedAt, d.deletedAt ?? null]);
    if (r.length) applied.documents++;
  }
  for (const x of lib.sources) count("sources", await upsertSource(db, x, null));
  for (const a of lib.attachments) count("attachments", await upsertLink(db, "document_sources", "source_id", a.documentId, a.sourceId, a.addedAt, a.deletedAt, null));
  for (const e of lib.evidence) count("evidence", await upsertEvidence(db, e, null));
  for (const l of lib.evidenceLinks) count("evidenceLinks", await upsertLink(db, "document_evidence", "evidence_id", l.documentId, l.evidenceId, l.addedAt, l.deletedAt, null));
  for (const f of lib.pdfFiles) count("pdfFiles", await upsertPdf(db, f, null));
  const cursor = Number((await db.query<{ m: string | null }>(`select greatest(
    (select max(rev) from projects), (select max(rev) from documents), (select max(rev) from sources), (select max(rev) from document_sources),
    (select max(rev) from evidence), (select max(rev) from document_evidence), (select max(rev) from pdf_files)) as m`))[0].m ?? 0);
  return { applied, conflicts, cursor };
}

/* ---------- import (M6-G) ---------- */

export async function importLibrary(db: UserDb, batchId: string, lib: WireLibrary): Promise<ImportReport> {
  const created = zero();
  const updated = zero();
  const unchanged = zero();
  const conflictedCopies: ImportReport["conflictedCopies"] = [];
  const tally = (k: keyof WireLibrary, r: "created" | "updated" | "unchanged") => (r === "created" ? created : r === "updated" ? updated : unchanged)[k]++;
  const now = Date.now();
  await db.query(`insert into import_batches (user_id, batch_id, started_at, status) values ($1,$2,$3,'running') on conflict (user_id, batch_id) do update set status = 'running'`, [db.userId, batchId, now]);

  for (const p of lib.projects) tally("projects", await upsertProject(db, p, batchId));
  for (const d of lib.documents) {
    await ensureProject(db, d.projectId, d.createdAt, batchId);
    const cur = (await db.query(`select * from documents where id = $1 for update`, [d.id]))[0];
    const clean = sanitizeHtml(d.content);
    if (!cur) {
      await insertDocument(db, d, batchId);
      tally("documents", "created");
      continue;
    }
    const server = document(cur);
    if (server.content === clean && server.title === d.title && server.deletedAt === d.deletedAt) {
      tally("documents", "unchanged");
      continue;
    }
    // Same id, different content: keep both. The newer stays under the id; the older becomes a deterministic "conflicted copy",
    // so importing the same file again finds the copy and changes nothing.
    const incomingNewer = d.updatedAt > server.updatedAt;
    const older = incomingNewer ? { ...server } : { ...d, content: clean };
    const copyId = `${d.id}-conflict-${batchId}`.slice(0, 128);
    const exists = (await db.query(`select 1 from documents where id = $1`, [copyId])).length > 0;
    if (!exists) {
      await insertDocument(db, { ...older, id: copyId, projectId: d.projectId, title: `${older.title} (conflicted copy)`, rev: undefined, baseRev: undefined }, batchId);
      conflictedCopies.push({ id: d.id, copyId });
      tally("documents", "created");
    } else tally("documents", "unchanged");
    if (incomingNewer) {
      await db.query(`update documents set title=$2, content=$3, updated_at=$4, deleted_at=$5 where id=$1`, [d.id, d.title, clean, d.updatedAt, d.deletedAt ?? null]);
      tally("documents", "updated");
    }
  }
  for (const x of lib.sources) tally("sources", await upsertSource(db, x, batchId));
  for (const a of lib.attachments) tally("attachments", await upsertLink(db, "document_sources", "source_id", a.documentId, a.sourceId, a.addedAt, a.deletedAt, batchId));
  for (const e of lib.evidence) tally("evidence", await upsertEvidence(db, e, batchId));
  for (const l of lib.evidenceLinks) tally("evidenceLinks", await upsertLink(db, "document_evidence", "evidence_id", l.documentId, l.evidenceId, l.addedAt, l.deletedAt, batchId));
  for (const f of lib.pdfFiles) tally("pdfFiles", await upsertPdf(db, f, batchId));
  await db.query(`update import_batches set finished_at = $3, status = 'done', counts = $4::jsonb where user_id = $1 and batch_id = $2`, [db.userId, batchId, Date.now(), JSON.stringify({ created, updated, unchanged })]);
  return { batchId, created, updated, unchanged, conflictedCopies };
}

/** Removes exactly the rows this batch created. Rows that existed before it, and everything else, are untouched. */
export async function undoImport(db: UserDb, batchId: string): Promise<Record<keyof WireLibrary, number>> {
  const removed = zero();
  const tables: [keyof WireLibrary, string][] = [["documents", "documents"], ["attachments", "document_sources"], ["evidenceLinks", "document_evidence"], ["pdfFiles", "pdf_files"], ["evidence", "evidence"], ["sources", "sources"], ["projects", "projects"]];
  for (const [k, t] of tables) removed[k] = (await db.query(`delete from ${t} where created_batch = $1 returning 1`, [batchId])).length;
  await db.query(`update import_batches set status = 'undone' where user_id = $1 and batch_id = $2`, [db.userId, batchId]);
  return removed;
}

/** Counts of live (not deleted) rows, for the verification report. */
export async function liveCounts(db: UserDb): Promise<Record<keyof WireLibrary, number>> {
  const c = async (t: string) => Number((await db.query<{ n: string }>(`select count(*) as n from ${t} where deleted_at is null`))[0].n);
  return { projects: await c("projects"), documents: await c("documents"), sources: await c("sources"), attachments: await c("document_sources"), evidence: await c("evidence"), evidenceLinks: await c("document_evidence"), pdfFiles: await c("pdf_files") };
}

export { emptyWire };
