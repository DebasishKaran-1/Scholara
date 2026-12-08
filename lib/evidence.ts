import { normaliseTitle } from "./sources";
import { generateId } from "./documents";
import type { DocumentEvidence, Evidence, EvidenceId, EvidenceType, PdfRef, Project, Source, SourceId } from "./types";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/**
 * Evidence: pure operations. No React, no DOM, no storage.
 *
 * Evidence points at a source by id. It never copies the source, and it is never deleted because a
 * source or a document was. Its link to a source changes only through relinkEvidence.
 */

export const EVIDENCE_TYPES: readonly EvidenceType[] = ["quotation", "paraphrase", "finding", "statistic", "note"];
export const EVIDENCE_TYPE_LABELS: Record<EvidenceType, string> = {
  quotation: "Direct quotation",
  paraphrase: "Paraphrased evidence",
  finding: "Research finding",
  statistic: "Statistical data",
  note: "Research note",
};

export const MAX_EXCERPT_LENGTH = 20000;
export const MAX_NOTES_LENGTH = 20000;
export const MAX_FIELD_LENGTH = 300;
export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 40;

/* ---------- input and validation ---------- */

export interface EvidenceInput {
  sourceId: SourceId;
  type: EvidenceType;
  excerpt: string;
  notes?: string;
  pages?: string;
  section?: string;
  location?: string;
  /** Raw tags, as typed. Normalised on save. */
  tags?: readonly string[];
  /** Where in an imported PDF this was captured. Honoured when creating; an edit never changes it. */
  pdf?: PdfRef;
}

export type EvidenceErrorField = "source" | "type" | "excerpt" | "notes" | "pages" | "section" | "location" | "tags" | "pdf";
export type EvidenceErrors = Partial<Record<EvidenceErrorField, string>>;
export type EvidenceResult = { ok: true; evidence: Evidence[]; record: Evidence } | { ok: false; errors: EvidenceErrors };

/** Lower-case, collapse spaces, strip a leading "#", drop empties and repeats, keep the first MAX_TAGS. */
export function normaliseTags(raw: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const t of raw ?? []) {
    const tag = t.replace(/^#+/, "").replace(/\s+/g, " ").trim().toLowerCase();
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out.slice(0, MAX_TAGS);
}

/** "a, b; c" becomes ["a", "b", "c"]. */
export const parseTagText = (text: string): string[] => normaliseTags(text.split(/[,;\n]+/));

const clean = (v: string | undefined | null): string | undefined => v?.replace(/[ \t]+/g, " ").trim() || undefined;

/** Pages are free text but must look like a page, a range or a short label such as "xii" or "e12345". */
const PAGES_SHAPE = /^[A-Za-z]?\d+[A-Za-z]?(\s*[-–—]\s*[A-Za-z]?\d+[A-Za-z]?)?$|^[ivxlcdm]+(\s*[-–—]\s*[ivxlcdm]+)?$/i;

export function validateEvidence(input: EvidenceInput, knownSource: (id: SourceId) => boolean): EvidenceErrors {
  const errors: EvidenceErrors = {};
  if (!input.sourceId) errors.source = "Choose the source this evidence comes from.";
  else if (!knownSource(input.sourceId)) errors.source = "That source is not in your library.";
  if (!EVIDENCE_TYPES.includes(input.type)) errors.type = "Choose an evidence type.";
  const excerpt = input.excerpt.trim();
  if (!excerpt) errors.excerpt = input.type === "note" ? "Write the note." : "Enter the excerpt, passage or figure.";
  else if (excerpt.length > MAX_EXCERPT_LENGTH) errors.excerpt = `Keep this under ${MAX_EXCERPT_LENGTH.toLocaleString()} characters.`;
  if ((input.notes ?? "").length > MAX_NOTES_LENGTH) errors.notes = `Keep notes under ${MAX_NOTES_LENGTH.toLocaleString()} characters.`;
  const pages = clean(input.pages);
  if (pages && !PAGES_SHAPE.test(pages)) errors.pages = "Use a page or range such as 12 or 12-14.";
  for (const k of ["section", "location"] as const) {
    if ((clean(input[k])?.length ?? 0) > MAX_FIELD_LENGTH) errors[k] = `Keep this under ${MAX_FIELD_LENGTH} characters.`;
  }
  if (input.pdf && (!input.pdf.fileId || !Number.isInteger(input.pdf.page) || input.pdf.page < 1)) errors.pdf = "The PDF page is not valid.";
  const rawTags = (input.tags ?? []).map((t) => t.replace(/^#+/, "").trim()).filter(Boolean);
  if (rawTags.some((t) => t.length > MAX_TAG_LENGTH)) errors.tags = `Each tag can be up to ${MAX_TAG_LENGTH} characters.`;
  else if (new Set(rawTags.map((t) => t.toLowerCase())).size > MAX_TAGS) errors.tags = `Use at most ${MAX_TAGS} tags.`;
  return errors;
}

/** The excerpt keeps its line breaks. Only trailing whitespace and CR are tidied. */
const tidyText = (v: string): string => v.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim();

function recordFrom(input: EvidenceInput): Omit<Evidence, "id" | "createdAt" | "updatedAt" | "origin"> {
  return {
    sourceId: input.sourceId,
    type: input.type,
    excerpt: tidyText(input.excerpt),
    notes: tidyText(input.notes ?? ""),
    pages: clean(input.pages),
    section: clean(input.section),
    location: clean(input.location),
    tags: normaliseTags(input.tags),
  };
}

/** A PDF reference is kept only when it names a file and a whole page number of at least 1. */
export const cleanPdfRef = (v: unknown): PdfRef | undefined =>
  isObject(v) && typeof v.fileId === "string" && v.fileId && typeof v.page === "number" && Number.isInteger(v.page) && v.page >= 1 ? { fileId: v.fileId, page: v.page } : undefined;

const idSet = (list: readonly Evidence[]): Set<string> => new Set(list.map((e) => e.id));

export function createEvidence(list: Evidence[], input: EvidenceInput, knownSource: (id: SourceId) => boolean, now: number): EvidenceResult {
  const errors = validateEvidence(input, knownSource);
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const pdf = cleanPdfRef(input.pdf);
  const record: Evidence = { id: generateId("ev", idSet(list)), ...recordFrom(input), ...(pdf ? { pdf } : {}), origin: pdf ? "pdf" : "manual", createdAt: now, updatedAt: now };
  return { ok: true, evidence: [...list, record], record };
}

/**
 * Edits a record in place of the same id. The source is NOT taken from the input: it stays as it was,
 * so an edit can never move evidence to another source. Use relinkEvidence for that.
 */
export function updateEvidence(list: Evidence[], id: EvidenceId, input: Omit<EvidenceInput, "sourceId">, now: number): EvidenceResult {
  const current = list.find((e) => e.id === id);
  if (!current) return { ok: false, errors: { source: "This evidence no longer exists." } };
  // The current source is accepted as known here: an edit must work even while the source is deleted or missing.
  const errors = validateEvidence({ ...input, sourceId: current.sourceId }, () => true);
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const next: Evidence = { ...current, ...recordFrom({ ...input, sourceId: current.sourceId }), id: current.id, sourceId: current.sourceId, origin: current.origin, createdAt: current.createdAt, updatedAt: now };
  return { ok: true, evidence: list.map((e) => (e.id === id ? next : e)), record: next };
}

/** Explicitly points a record at a different, existing source. Everything else about it is kept. */
export function relinkEvidence(list: Evidence[], id: EvidenceId, sourceId: SourceId, knownSource: (id: SourceId) => boolean, now: number): EvidenceResult {
  const current = list.find((e) => e.id === id);
  if (!current) return { ok: false, errors: { source: "This evidence no longer exists." } };
  if (!knownSource(sourceId)) return { ok: false, errors: { source: "That source is not in your library." } };
  if (current.sourceId === sourceId) return { ok: true, evidence: list, record: current };
  const next = { ...current, sourceId, updatedAt: now };
  return { ok: true, evidence: list.map((e) => (e.id === id ? next : e)), record: next };
}

export const deleteEvidence = (list: Evidence[], id: EvidenceId): Evidence[] => (list.some((e) => e.id === id) ? list.filter((e) => e.id !== id) : list);

/* ---------- source state ---------- */

export type EvidenceSourceState = "ok" | "deleted" | "missing";

/** `deleted`: the source is soft-deleted and can be restored. `missing`: no such record exists. */
export function evidenceSourceState(e: Pick<Evidence, "sourceId">, lookup: (id: SourceId) => Source | undefined): EvidenceSourceState {
  const s = lookup(e.sourceId);
  return !s ? "missing" : s.deletedAt !== undefined ? "deleted" : "ok";
}

/* ---------- document links ---------- */

export const isEvidenceLinked = (links: readonly DocumentEvidence[], documentId: string, evidenceId: EvidenceId): boolean =>
  links.some((l) => l.documentId === documentId && l.evidenceId === evidenceId);

/** Links evidence to a document. A repeat changes nothing and returns the same array. */
export function linkEvidence(links: DocumentEvidence[], documentId: string, evidenceId: EvidenceId, now: number): DocumentEvidence[] {
  return isEvidenceLinked(links, documentId, evidenceId) ? links : [...links, { documentId, evidenceId, addedAt: now }];
}

/** Removes the link only. The evidence record is untouched. */
export function unlinkEvidence(links: DocumentEvidence[], documentId: string, evidenceId: EvidenceId): DocumentEvidence[] {
  return isEvidenceLinked(links, documentId, evidenceId) ? links.filter((l) => !(l.documentId === documentId && l.evidenceId === evidenceId)) : links;
}

/** When a document is deleted its links go; the evidence stays. */
export const removeDocumentEvidenceLinks = (links: DocumentEvidence[], documentId: string): DocumentEvidence[] =>
  links.some((l) => l.documentId === documentId) ? links.filter((l) => l.documentId !== documentId) : links;

/** When evidence is deleted its links go with it. */
export const removeEvidenceLinks = (links: DocumentEvidence[], evidenceId: EvidenceId): DocumentEvidence[] =>
  links.some((l) => l.evidenceId === evidenceId) ? links.filter((l) => l.evidenceId !== evidenceId) : links;

export const documentsForEvidence = (links: readonly DocumentEvidence[], evidenceId: EvidenceId): string[] =>
  links.filter((l) => l.evidenceId === evidenceId).map((l) => l.documentId);

export function evidenceForDocument(list: readonly Evidence[], links: readonly DocumentEvidence[], documentId: string): Evidence[] {
  const byId = new Map(list.map((e) => [e.id, e]));
  return links
    .filter((l) => l.documentId === documentId)
    .sort((a, b) => a.addedAt - b.addedAt)
    .map((l) => byId.get(l.evidenceId))
    .filter((e): e is Evidence => !!e);
}

/** Drops links to documents or evidence that do not exist and collapses repeats. Evidence is never dropped here. */
export function reconcileEvidenceLinks(links: DocumentEvidence[], projects: readonly Project[], list: readonly Evidence[]): DocumentEvidence[] {
  const docs = new Set(projects.flatMap((p) => p.documents.map((d) => d.id)));
  const ids = idSet(list);
  const seen = new Set<string>();
  const next = links.filter((l) => {
    const key = `${l.documentId}\u0000${l.evidenceId}`;
    if (!docs.has(l.documentId) || !ids.has(l.evidenceId) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return next.length === links.length ? links : next;
}

/* ---------- search, filter, sort ---------- */

export type EvidenceSort = "created-desc" | "created-asc" | "updated-desc" | "updated-asc";

export interface EvidenceQuery {
  text?: string;
  type?: EvidenceType | "all";
  sourceId?: SourceId | "all";
  tag?: string | "all";
  /** Only evidence linked to this document. */
  documentId?: string;
  sort?: EvidenceSort;
}

const fold = (s: string): string => normaliseTitle(s);

/** Every term must appear in the excerpt, notes, section, location or a tag (case, accents and punctuation ignored). */
export function matchesEvidenceText(e: Evidence, text: string): boolean {
  const terms = fold(text).split(" ").filter(Boolean);
  if (terms.length === 0) return true;
  const hay = fold([e.excerpt, e.notes, e.section ?? "", e.location ?? "", e.tags.join(" ")].join(" \n "));
  return terms.every((t) => hay.includes(t));
}

export function queryEvidence(list: readonly Evidence[], links: readonly DocumentEvidence[], q: EvidenceQuery): Evidence[] {
  const inDoc = q.documentId !== undefined ? new Set(links.filter((l) => l.documentId === q.documentId).map((l) => l.evidenceId)) : null;
  const out = list.filter(
    (e) =>
      (!inDoc || inDoc.has(e.id)) &&
      (!q.type || q.type === "all" || e.type === q.type) &&
      (!q.sourceId || q.sourceId === "all" || e.sourceId === q.sourceId) &&
      (!q.tag || q.tag === "all" || e.tags.includes(q.tag)) &&
      matchesEvidenceText(e, q.text ?? ""),
  );
  const sort = q.sort ?? "created-desc";
  const key = (e: Evidence) => (sort.startsWith("created") ? e.createdAt : e.updatedAt);
  const dir = sort.endsWith("asc") ? 1 : -1;
  // The id breaks ties so the order is stable between renders.
  return [...out].sort((a, b) => (key(a) - key(b)) * dir || (a.id < b.id ? -1 : 1) * dir);
}

/** Tags in use with how many records carry each, most used first. */
export function tagCounts(list: readonly Evidence[]): { tag: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const e of list) for (const t of e.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1));
}

/** Sources that have evidence, with counts, for the source filter. Includes ids with no record. */
export function sourceCounts(list: readonly Evidence[]): { sourceId: SourceId; count: number }[] {
  const counts = new Map<SourceId, number>();
  for (const e of list) counts.set(e.sourceId, (counts.get(e.sourceId) ?? 0) + 1);
  return [...counts].map(([sourceId, count]) => ({ sourceId, count }));
}

/* ---------- reading stored data ---------- */

/** A stored record, or null when it is unusable. A source id that matches no record is kept: that is the "missing" state. */
export function parseEvidence(v: unknown, fallbackTime: number): Evidence | null {
  if (!isObject(v) || typeof v.id !== "string" || !v.id || typeof v.sourceId !== "string" || !v.sourceId) return null;
  if (typeof v.excerpt !== "string" || !v.excerpt.trim()) return null;
  if (!EVIDENCE_TYPES.includes(v.type as EvidenceType)) return null;
  const str = (x: unknown) => (typeof x === "string" ? clean(x) : undefined);
  const createdAt = typeof v.createdAt === "number" ? v.createdAt : fallbackTime;
  return {
    id: v.id,
    sourceId: v.sourceId,
    type: v.type as EvidenceType,
    excerpt: tidyText(v.excerpt),
    notes: typeof v.notes === "string" ? tidyText(v.notes) : "",
    pages: str(v.pages),
    section: str(v.section),
    location: str(v.location),
    tags: normaliseTags(Array.isArray(v.tags) ? v.tags.filter((t): t is string => typeof t === "string") : []),
    ...(cleanPdfRef(v.pdf) ? { pdf: cleanPdfRef(v.pdf) } : {}),
    origin: v.origin === "pdf" ? "pdf" : "manual",
    createdAt,
    updatedAt: typeof v.updatedAt === "number" ? v.updatedAt : createdAt,
  };
}

/* ---------- planning an insertion into the editor ---------- */

/** APA sets quotations of 40 or more words apart as a block quotation, without quotation marks. */
export const BLOCK_QUOTE_WORDS = 40;
const wordCount = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;

export interface InsertionPlan {
  /** "inline": at the cursor. "block": a block quotation after the current block. */
  kind: "inline" | "block";
  /** Lines of text. Several lines become line breaks (inline) or paragraphs (block). */
  lines: string[];
}

/** Strips one pair of surrounding quotation marks so a quotation is not quoted twice. */
const unquote = (t: string): string => t.replace(/^[“"‘']\s*([\s\S]*?)\s*[”"’']$/, "$1");

export function planInsertion(e: Pick<Evidence, "type" | "excerpt">): InsertionPlan {
  const text = e.excerpt.replace(/\r\n?/g, "\n").trim();
  if (e.type !== "quotation") return { kind: "inline", lines: text.split("\n") };
  const body = unquote(text);
  if (wordCount(body) >= BLOCK_QUOTE_WORDS) return { kind: "block", lines: body.split(/\n+/) };
  const lines = body.split("\n");
  lines[0] = `“${lines[0]}`;
  lines[lines.length - 1] = `${lines[lines.length - 1]}”`;
  return { kind: "inline", lines };
}
