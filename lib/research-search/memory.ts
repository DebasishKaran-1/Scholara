import { foldText } from "../pdf-search";
import { MIN_QUERY, type SourceState } from "../pdf-global-search";
import type { Evidence, EvidenceId, EvidenceType, PdfRef, Source, SourceId } from "../types";
import { countPhrase, markWords, phraseOf, phraseSnippet, wordsOf, type Segment } from "./text";

/**
 * Unified search over what is already in memory: evidence excerpts, evidence notes and source metadata. Pure and
 * synchronous; it reads the records it is given and returns ids and counts. Snippets and highlights are built separately,
 * only for the results that are shown (evidenceSnippet, sourceFields).
 *
 * Folded text is remembered per record object in a WeakMap. Records are replaced, never mutated, when they change, so an
 * edited record is folded again and a deleted one is forgotten with it. Nothing is stored.
 */

export interface ResearchScope {
  query: string;
  /** Every source record, deleted ones included. */
  sources: readonly Source[];
  /** Results from deleted or missing sources are included only when this is true. Never restores anything. */
  includeDeleted: boolean;
  /** Only this source. */
  sourceId?: SourceId;
}

export type EvidenceField = "excerpt" | "note";

export interface EvidenceMatch {
  kind: EvidenceField;
  evidenceId: EvidenceId;
  sourceId: SourceId;
  sourceState: SourceState;
  evidenceType: EvidenceType;
  /** Times the phrase occurs in this field. */
  count: number;
  pdf?: PdfRef;
}

export type SourceField = "title" | "authors" | "year" | "containerTitle" | "publisher" | "doi";

export const SOURCE_FIELD_LABELS: Record<SourceField, string> = {
  title: "Title",
  authors: "Authors",
  year: "Year",
  containerTitle: "Publication",
  publisher: "Publisher",
  doi: "DOI",
};

const FIELDS: readonly SourceField[] = ["title", "authors", "year", "containerTitle", "publisher", "doi"];

export interface SourceMatch {
  kind: "source";
  sourceId: SourceId;
  sourceState: SourceState;
  /** Fields where at least one word of the query was found, in display order. */
  fields: SourceField[];
}

export interface MemoryResults {
  excerpts: EvidenceMatch[];
  notes: EvidenceMatch[];
  sources: SourceMatch[];
}

const foldedEvidence = new WeakMap<Evidence, { excerpt: string; notes: string }>();
const foldedSource = new WeakMap<Source, Record<SourceField, string>>();

function evidenceText(e: Evidence) {
  let f = foldedEvidence.get(e);
  if (!f) {
    f = { excerpt: foldText(e.excerpt), notes: foldText(e.notes) };
    foldedEvidence.set(e, f);
  }
  return f;
}

/** The displayed value of one metadata field. */
export function sourceFieldValue(s: Source, field: SourceField): string {
  switch (field) {
    case "authors":
      return s.authors.map((a) => (a.given ? `${a.given} ${a.family}` : a.family)).join(", ");
    case "year":
      return s.year !== undefined ? String(s.year) : "";
    default:
      return s[field] ?? "";
  }
}

function sourceText(s: Source) {
  let f = foldedSource.get(s);
  if (!f) {
    f = Object.fromEntries(FIELDS.map((k) => [k, foldText(sourceFieldValue(s, k))])) as Record<SourceField, string>;
    foldedSource.set(s, f);
  }
  return f;
}

export const EMPTY_MEMORY: MemoryResults = { excerpts: [], notes: [], sources: [] };

export function searchMemory(evidence: readonly Evidence[], scope: ResearchScope): MemoryResults {
  const phrase = phraseOf(scope.query);
  if (scope.query.trim().length < MIN_QUERY || !phrase) return EMPTY_MEMORY;
  const known = new Map(scope.sources.map((s) => [s.id, s]));
  const stateOf = (id: SourceId): SourceState => {
    const s = known.get(id);
    return !s ? "missing" : s.deletedAt !== undefined ? "deleted" : "active";
  };
  const inScope = (sourceId: SourceId, state: SourceState) => (!scope.sourceId || sourceId === scope.sourceId) && (state === "active" || scope.includeDeleted);

  const excerpts: EvidenceMatch[] = [];
  const notes: EvidenceMatch[] = [];
  // Most recently edited first; the id breaks ties so the order is stable.
  const ordered = [...evidence].sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1));
  for (const e of ordered) {
    const state = stateOf(e.sourceId);
    if (!inScope(e.sourceId, state)) continue;
    const t = evidenceText(e);
    const base = { evidenceId: e.id, sourceId: e.sourceId, sourceState: state, evidenceType: e.type, ...(e.pdf ? { pdf: e.pdf } : {}) };
    const inExcerpt = countPhrase(t.excerpt, phrase);
    if (inExcerpt > 0) excerpts.push({ kind: "excerpt", count: inExcerpt, ...base });
    const inNotes = countPhrase(t.notes, phrase);
    if (inNotes > 0) notes.push({ kind: "note", count: inNotes, ...base });
  }

  const words = wordsOf(scope.query);
  const sources: SourceMatch[] = [];
  if (words.length > 0) {
    for (const s of [...scope.sources].sort((a, b) => a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1))) {
      const state: SourceState = s.deletedAt !== undefined ? "deleted" : "active";
      if (!inScope(s.id, state)) continue;
      const t = sourceText(s);
      const fields = FIELDS.filter((f) => words.some((w) => t[f].includes(w)));
      if (fields.length > 0 && words.every((w) => fields.some((f) => t[f].includes(w)))) sources.push({ kind: "source", sourceId: s.id, sourceState: state, fields });
    }
  }
  return { excerpts, notes, sources };
}

/** The first occurrence of the query in a record's excerpt or notes, for display. */
export const evidenceSnippet = (e: Pick<Evidence, "excerpt" | "notes">, kind: EvidenceField, query: string): Segment[] =>
  phraseSnippet(kind === "excerpt" ? e.excerpt : e.notes, query) ?? [{ text: (kind === "excerpt" ? e.excerpt : e.notes).slice(0, 120), hit: false }];

/** The matched fields of a source, with every word of the query marked. */
export function sourceFields(s: Source, fields: readonly SourceField[], query: string): { field: SourceField; label: string; segments: Segment[] }[] {
  const words = wordsOf(query);
  return fields.map((field) => ({ field, label: SOURCE_FIELD_LABELS[field], segments: markWords(sourceFieldValue(s, field), words).segments }));
}
