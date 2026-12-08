import { citedSourceIds, countCitations } from "./citations";
import type { DocumentSource, Project, Source, SourceId } from "./types";

/**
 * Pure operations on document-source relationships. No React, no storage.
 *
 * Invariant: every citation in a document whose source record exists is backed by an attachment
 * row for that document. Attached does not imply cited (a source may be attached and unused).
 * All operations are idempotent and return the same array reference when nothing changed.
 */

export const isAttached = (attachments: readonly DocumentSource[], documentId: string, sourceId: SourceId): boolean =>
  attachments.some((a) => a.documentId === documentId && a.sourceId === sourceId);

/** Attaches a source to a document. A repeat call changes nothing. */
export function attachSource(attachments: DocumentSource[], documentId: string, sourceId: SourceId, now: number): DocumentSource[] {
  if (isAttached(attachments, documentId, sourceId)) return attachments;
  return [...attachments, { documentId, sourceId, addedAt: now }];
}

export type DetachResult =
  | { ok: true; attachments: DocumentSource[] }
  /** The document still cites the source, so detaching would break the invariant. */
  | { ok: false; reason: "cited"; count: number };

/**
 * Detaches a source from a document. The source stays in the library. Refused while the document
 * still cites it; the caller must remove those citations first.
 */
export function detachSource(
  attachments: DocumentSource[],
  documentId: string,
  sourceId: SourceId,
  documentHtml: string,
): DetachResult {
  const count = countCitations(documentHtml, sourceId);
  if (count > 0) return { ok: false, reason: "cited", count };
  if (!isAttached(attachments, documentId, sourceId)) return { ok: true, attachments };
  return { ok: true, attachments: attachments.filter((a) => !(a.documentId === documentId && a.sourceId === sourceId)) };
}

/** Removes every attachment of a deleted document. Other documents and all sources are untouched. */
export function removeDocumentAttachments(attachments: DocumentSource[], documentId: string): DocumentSource[] {
  return attachments.some((a) => a.documentId === documentId) ? attachments.filter((a) => a.documentId !== documentId) : attachments;
}

/** Sources attached to a document, in the order they were attached. Deleted ones only on request. */
export function sourcesForDocument(
  attachments: readonly DocumentSource[],
  sources: readonly Source[],
  documentId: string,
  opts: { includeDeleted?: boolean } = {},
): Source[] {
  const byId = new Map(sources.map((s) => [s.id, s]));
  return attachments
    .filter((a) => a.documentId === documentId)
    .sort((a, b) => a.addedAt - b.addedAt)
    .map((a) => byId.get(a.sourceId))
    .filter((s): s is Source => !!s && (opts.includeDeleted === true || s.deletedAt === undefined));
}

export const documentsForSource = (attachments: readonly DocumentSource[], sourceId: SourceId): string[] =>
  attachments.filter((a) => a.sourceId === sourceId).map((a) => a.documentId);

/**
 * Attaches every source cited in `html` that exists in the library (deleted ones included, so a
 * document keeps its relationship to a source that may later be restored). Used when a citation is
 * inserted, when a fragment containing citations is pasted into another document, and on load.
 * Citations whose id matches no record are left alone: they stay in the text as missing sources.
 */
export function attachCitedSources(
  attachments: DocumentSource[],
  documentId: string,
  html: string,
  sources: readonly Source[],
  now: number,
): DocumentSource[] {
  const known = new Set(sources.map((s) => s.id));
  let next = attachments;
  for (const id of citedSourceIds(html)) if (known.has(id)) next = attachSource(next, documentId, id, now);
  return next;
}

/**
 * Enforces the invariant across the whole project tree. Drops rows that point at a document or
 * source that does not exist, then adds any attachment a citation requires.
 */
export function reconcileAttachments(
  attachments: DocumentSource[],
  projects: readonly Project[],
  sources: readonly Source[],
  now: number,
): DocumentSource[] {
  const docIds = new Set(projects.flatMap((p) => p.documents.map((d) => d.id)));
  const sourceIds = new Set(sources.map((s) => s.id));
  let next = attachments.filter((a) => docIds.has(a.documentId) && sourceIds.has(a.sourceId));
  if (next.length === attachments.length) next = attachments;
  for (const p of projects) for (const d of p.documents) next = attachCitedSources(next, d.id, d.content, sources, now);
  return next;
}
