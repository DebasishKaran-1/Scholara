import { parseCitationIds } from "./citation-model";
import type { Project, Source, SourceId } from "./types";

/**
 * Pure helpers for reading citations out of saved document HTML. No React, no DOM, no storage.
 *
 * Citations are `<span data-citation="{sourceId} {sourceId}...">` elements written by the Tiptap
 * `Citation` node: one id for the common case, several (space separated) for a multi-source citation.
 * The attribute is the only authoritative part; any text inside the span is a display cache, and the
 * optional `data-label` is a cache written by older versions.
 *
 * Scanning is done on start tags only. Text content is HTML-escaped by the editor, so prose that
 * merely mentions "data-citation" can never match.
 */

const START_TAG = /<span\b[^>]*?\sdata-citation\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

const decodeAttr = (v: string) =>
  v
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** Every cited source id in document order, repeats included. A multi-source citation yields one id per source. */
export function extractCitations(html: string): SourceId[] {
  const out: SourceId[] = [];
  for (const m of html.matchAll(START_TAG)) out.push(...parseCitationIds(decodeAttr(m[1] ?? m[2] ?? "")));
  return out;
}

/** Distinct cited ids, in order of first appearance. */
export function citedSourceIds(html: string): SourceId[] {
  return [...new Set(extractCitations(html))];
}

/** Total citations, or the citations of one source. */
export function countCitations(html: string, sourceId?: SourceId): number {
  const all = extractCitations(html);
  return sourceId === undefined ? all.length : all.filter((id) => id === sourceId).length;
}

/** How widely a source is cited. Used for the deletion warning. */
export function citationUsage(
  documents: Iterable<{ id: string; content: string }>,
  sourceId: SourceId,
): { citations: number; documents: number } {
  let citations = 0;
  let docs = 0;
  for (const d of documents) {
    const n = countCitations(d.content, sourceId);
    if (n > 0) {
      citations += n;
      docs++;
    }
  }
  return { citations, documents: docs };
}

export type CitationResolution =
  | { status: "ok"; source: Source }
  /** Soft-deleted: the record exists and can be restored. */
  | { status: "deleted"; source: Source }
  /** No record at all. Nothing is ever substituted. */
  | { status: "unknown" };

/** Resolves a citation's stable id against the library. Never falls back to another source. */
export function resolveCitation(sources: readonly Source[], id: SourceId): CitationResolution {
  const source = sources.find((s) => s.id === id);
  if (!source) return { status: "unknown" };
  return source.deletedAt === undefined ? { status: "ok", source } : { status: "deleted", source };
}

/* ---------- legacy migration ---------- */

const CITATION_TAG = /<span\b[^>]*?\sdata-citation\s*=\s*(?:"[^"]*"|'[^']*')[^>]*>/gi;
const LABEL_ATTR = /\sdata-label\s*=\s*(?:"[^"]*"|'[^']*')/i;

/**
 * Normalises citations written by earlier versions. Older citations carried a cached display label
 * ("Turing 1950") next to the id. The id is the identity, so wherever it resolves to a library
 * record the label is dropped and the citation is rendered live. An id that does not resolve keeps
 * its label, so the reader can still see what the citation said. Nothing else in the document is
 * touched. Running it again changes nothing, and it returns the same string when there is nothing to do.
 */
export function migrateCitationHtml(html: string, known: ReadonlySet<SourceId>): string {
  if (!html.includes("data-label")) return html;
  return html.replace(CITATION_TAG, (tag) => {
    const m = tag.match(/\sdata-citation\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const ids = parseCitationIds(decodeAttr(m?.[1] ?? m?.[2] ?? ""));
    return ids.length > 0 && ids.every((id) => known.has(id)) ? tag.replace(LABEL_ATTR, "") : tag;
  });
}

export interface CitationMigration {
  projects: Project[];
  /** Documents whose HTML changed. */
  rewritten: number;
  /** Citations (by id) that match no library record. They are kept and shown as missing. */
  unresolved: SourceId[];
}

/** Applies `migrateCitationHtml` to every document. Safe to repeat. */
export function migrateCitations(projects: Project[], sources: readonly Source[]): CitationMigration {
  const known = new Set(sources.map((s) => s.id));
  const unresolved = new Set<SourceId>();
  let rewritten = 0;
  const next = projects.map((p) => {
    let changed = false;
    const documents = p.documents.map((d) => {
      for (const id of extractCitations(d.content)) if (!known.has(id)) unresolved.add(id);
      const content = migrateCitationHtml(d.content, known);
      if (content === d.content) return d;
      changed = true;
      rewritten++;
      return { ...d, content };
    });
    return changed ? { ...p, documents } : p;
  });
  return { projects: rewritten > 0 ? next : projects, rewritten, unresolved: [...unresolved] };
}
