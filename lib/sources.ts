import { generateId } from "./documents";
import type { Author, Source, SourceId, SourceType } from "./types";

/**
 * Pure, immutable operations on the global source library. No React, no storage.
 * Time and id generation are explicit so everything here is deterministic to test.
 */

export const SOURCE_TYPES: readonly SourceType[] = [
  "journal-article",
  "conference-paper",
  "book",
  "book-chapter",
  "thesis",
  "report",
  "website",
  "preprint",
  "other",
];

export const MAX_TITLE_LENGTH = 500;
/** Real abstracts are a few thousand characters. The cap stops one record from using up the browser storage quota. */
export const MAX_ABSTRACT_LENGTH = 20000;
export const MIN_YEAR = 1000;

/** What a form submits. Only `title` is required. Everything else may be omitted or blank. */
export interface SourceInput {
  type?: SourceType;
  title: string;
  authors?: Author[];
  containerTitle?: string;
  year?: number | null;
  doi?: string;
  url?: string;
  abstract?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  pageCount?: number | null;
  publisher?: string;
}

export type SourceErrorField = "title" | "authors" | "year" | "doi" | "url" | "pageCount" | "abstract" | "general";
export type SourceErrors = Partial<Record<SourceErrorField, string>>;
export type SourceResult =
  | { ok: true; sources: Source[]; source: Source }
  | { ok: false; errors: SourceErrors };

/* ---------- normalisation ---------- */

const DOI_SHAPE = /^10\.\d{4,9}\/\S+$/;

/** Lowercase, no resolver or "doi:" prefix, no whitespace. Undefined when blank or not DOI-shaped. */
export function normaliseDoi(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const v = raw
    .trim()
    .replace(/^(?:https?:\/\/)?(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .replace(/\s+/g, "")
    .toLowerCase();
  return DOI_SHAPE.test(v) ? v : undefined;
}

/** Trimmed http(s) URL, or undefined when blank or invalid. */
export function normaliseUrl(raw: string | undefined | null): string | undefined {
  const v = raw?.trim();
  if (!v) return undefined;
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:" ? v : undefined;
  } catch {
    return undefined;
  }
}

/** For duplicate matching: case, accents, punctuation and spacing are ignored. */
export function normaliseTitle(raw: string): string {
  return raw
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const clean = (v: string | undefined | null) => v?.replace(/\s+/g, " ").trim() || undefined;

/* ---------- authors ---------- */

/** "Yann LeCun" becomes { given: "Yann", family: "LeCun" }. A single token is a family name. */
export function parseAuthorName(raw: string): Author | null {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.length === 1) return { family: parts[0] };
  return { given: parts.slice(0, -1).join(" "), family: parts[parts.length - 1] };
}

export const fullName = (a: Author) => (a.given ? `${a.given} ${a.family}` : a.family);
export const authorsLine = (s: Pick<Source, "authors">) => s.authors.map(fullName).join(", ");

/** Short text cached inside a citation. Display only, never used to resolve a source. */
export function citationLabel(s: Pick<Source, "id" | "authors" | "year" | "title">): string {
  if (/^S\d+$/.test(s.id)) return s.id;
  const first = s.authors[0]?.family ?? s.title.slice(0, 24);
  return s.year ? `${first} ${s.year}` : first;
}

/** Short tag for list rows: the old "S1" for migrated sources, a short code for new ones. */
export const sourceBadge = (id: SourceId): string => (/^S\d+$/.test(id) ? id : id.replace(/^src-/, "").slice(0, 4).toUpperCase());

/* ---------- validation and construction ---------- */

type Fields = Omit<Source, "id" | "createdAt" | "updatedAt" | "deletedAt">;

function buildFields(input: SourceInput, now: number): { fields: Fields } | { errors: SourceErrors } {
  const errors: SourceErrors = {};

  const title = clean(input.title);
  if (!title) errors.title = "Title is required.";
  else if (title.length > MAX_TITLE_LENGTH) errors.title = `Title must be ${MAX_TITLE_LENGTH} characters or fewer.`;

  const authors: Author[] = [];
  for (const a of input.authors ?? []) {
    const family = clean(a.family);
    const given = clean(a.given);
    if (!family && !given) continue; // an untouched blank row
    if (!family) {
      errors.authors = "Every author needs a family name.";
      break;
    }
    authors.push(given ? { given, family } : { family });
  }

  let year: number | undefined;
  if (input.year !== undefined && input.year !== null) {
    const maxYear = new Date(now).getUTCFullYear() + 1;
    if (!Number.isInteger(input.year) || input.year < MIN_YEAR || input.year > maxYear) {
      errors.year = `Year must be between ${MIN_YEAR} and ${maxYear}.`;
    } else year = input.year;
  }

  let doi: string | undefined;
  if (clean(input.doi)) {
    doi = normaliseDoi(input.doi);
    if (!doi) errors.doi = "That does not look like a DOI (expected something like 10.1038/nature14539).";
  }

  let url: string | undefined;
  if (clean(input.url)) {
    url = normaliseUrl(input.url);
    if (!url) errors.url = "Enter a full web address starting with http:// or https://.";
  }

  let pageCount: number | undefined;
  if (input.pageCount !== undefined && input.pageCount !== null) {
    if (!Number.isInteger(input.pageCount) || input.pageCount < 1) errors.pageCount = "Page count must be a positive whole number.";
    else pageCount = input.pageCount;
  }

  if ((input.abstract?.trim().length ?? 0) > MAX_ABSTRACT_LENGTH) {
    errors.abstract = `Abstract must be ${MAX_ABSTRACT_LENGTH.toLocaleString("en-US")} characters or fewer.`;
  }

  if (Object.keys(errors).length > 0) return { errors };

  const type = input.type && SOURCE_TYPES.includes(input.type) ? input.type : "other";
  const fields: Fields = { type, title: title as string, authors };
  const optional = {
    containerTitle: clean(input.containerTitle),
    year,
    doi,
    url,
    abstract: input.abstract?.trim() || undefined,
    volume: clean(input.volume),
    issue: clean(input.issue),
    pages: clean(input.pages),
    pageCount,
    publisher: clean(input.publisher),
  };
  for (const [k, v] of Object.entries(optional)) if (v !== undefined) (fields as unknown as Record<string, unknown>)[k] = v;
  return { fields };
}

export const sourceIds = (sources: readonly Source[]): Set<string> => new Set(sources.map((s) => s.id));

/**
 * Adds a source. Ids come from random generation and are checked against every id ever used,
 * including soft-deleted ones, so an id is never reissued and a citation can never silently
 * start pointing at a different record.
 */
export function createSource(sources: Source[], input: SourceInput, now: number): SourceResult {
  const built = buildFields(input, now);
  if ("errors" in built) return { ok: false, errors: built.errors };
  const source: Source = { id: generateId("src", sourceIds(sources)), ...built.fields, createdAt: now, updatedAt: now };
  return { ok: true, sources: [...sources, source], source };
}

const editable = (s: Source): string => {
  const { id: _i, createdAt: _c, updatedAt: _u, deletedAt: _d, ...rest } = s;
  void _i; void _c; void _u; void _d;
  return JSON.stringify(Object.entries(rest).sort(([a], [b]) => a.localeCompare(b)));
};

/**
 * Replaces the editable fields of an active source with the submitted values.
 * Returns the same array when nothing changed, and leaves `updatedAt` alone in that case.
 */
export function updateSource(sources: Source[], id: SourceId, input: SourceInput, now: number): SourceResult {
  const current = sources.find((s) => s.id === id);
  if (!current) return { ok: false, errors: { general: "That source no longer exists." } };
  if (current.deletedAt !== undefined) return { ok: false, errors: { general: "Restore this source before editing it." } };
  const built = buildFields(input, now);
  if ("errors" in built) return { ok: false, errors: built.errors };
  const next: Source = { ...built.fields, id, createdAt: current.createdAt, updatedAt: now };
  if (editable(next) === editable(current)) return { ok: true, sources, source: current };
  return { ok: true, sources: sources.map((s) => (s.id === id ? next : s)), source: next };
}

/* ---------- soft delete ---------- */

export const activeSources = (sources: readonly Source[]): Source[] => sources.filter((s) => s.deletedAt === undefined);
export const deletedSources = (sources: readonly Source[]): Source[] =>
  sources.filter((s) => s.deletedAt !== undefined).sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));

/** Marks a source deleted. The record, its metadata, attachments and citations are all kept. */
export function softDeleteSource(sources: Source[], id: SourceId, now: number): Source[] {
  const current = sources.find((s) => s.id === id);
  if (!current || current.deletedAt !== undefined) return sources;
  return sources.map((s) => (s.id === id ? { ...s, deletedAt: now } : s));
}

/** Brings a deleted source back. Every citation and attachment that referenced it works again. */
export function restoreSource(sources: Source[], id: SourceId): Source[] {
  const current = sources.find((s) => s.id === id);
  if (!current || current.deletedAt === undefined) return sources;
  return sources.map((s) => {
    if (s.id !== id) return s;
    const { deletedAt: _d, ...rest } = s;
    void _d;
    return rest;
  });
}

/* ---------- duplicates ---------- */

export interface DuplicateMatch {
  source: Source;
  /** DOI is the strongest signal; title and year is the fallback. */
  reason: "doi" | "title-year";
}

/**
 * Finds likely duplicates of a candidate. Matches by DOI first, then by normalised title plus year
 * (a missing year never matches on title alone). Deleted sources are ignored unless asked for.
 * This only reports; the caller decides whether to warn, and the user can always proceed.
 */
export function findDuplicates(
  sources: readonly Source[],
  candidate: { title?: string; year?: number | null; doi?: string },
  opts: { excludeId?: SourceId; includeDeleted?: boolean } = {},
): DuplicateMatch[] {
  const doi = normaliseDoi(candidate.doi);
  const title = candidate.title ? normaliseTitle(candidate.title) : "";
  const year = candidate.year ?? undefined;
  const out: DuplicateMatch[] = [];
  for (const s of sources) {
    if (s.id === opts.excludeId) continue;
    if (s.deletedAt !== undefined && !opts.includeDeleted) continue;
    if (doi && s.doi === doi) out.push({ source: s, reason: "doi" });
  }
  for (const s of sources) {
    if (s.id === opts.excludeId || out.some((m) => m.source.id === s.id)) continue;
    if (s.deletedAt !== undefined && !opts.includeDeleted) continue;
    if (title && year !== undefined && s.year === year && normaliseTitle(s.title) === title) {
      out.push({ source: s, reason: "title-year" });
    }
  }
  return out;
}

/* ---------- reading stored records ---------- */

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isString = (v: unknown): v is string => typeof v === "string";
const optString = (v: unknown) => (isString(v) && v.trim() ? v : undefined);
const optInt = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : undefined);
const time = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : fallback);

function assign(target: Source, extra: Record<string, unknown>): Source {
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) (target as unknown as Record<string, unknown>)[k] = v;
  return target;
}

/** Reads a version 3 record. Returns null when it cannot be trusted. */
export function parseSource(v: unknown, fallbackTime: number): Source | null {
  if (!isObject(v) || !isString(v.id) || !v.id.trim() || !isString(v.title) || !v.title.trim()) return null;
  if (!Array.isArray(v.authors)) return null;
  const authors: Author[] = [];
  for (const a of v.authors) {
    if (!isObject(a) || !isString(a.family) || !a.family.trim()) return null;
    authors.push(isString(a.given) && a.given.trim() ? { given: a.given, family: a.family } : { family: a.family });
  }
  const createdAt = time(v.createdAt, fallbackTime);
  const source: Source = {
    id: v.id,
    type: isString(v.type) && SOURCE_TYPES.includes(v.type as SourceType) ? (v.type as SourceType) : "other",
    title: v.title,
    authors,
    createdAt,
    updatedAt: time(v.updatedAt, createdAt),
  };
  return assign(source, {
    containerTitle: optString(v.containerTitle),
    year: typeof v.year === "number" && Number.isInteger(v.year) ? v.year : undefined,
    doi: optString(v.doi),
    url: optString(v.url),
    abstract: optString(v.abstract),
    volume: optString(v.volume),
    issue: optString(v.issue),
    pages: optString(v.pages),
    pageCount: optInt(v.pageCount),
    publisher: optString(v.publisher),
    deletedAt: typeof v.deletedAt === "number" && v.deletedAt > 0 ? v.deletedAt : undefined,
  });
}

/** The old form stored this when no venue or abstract was entered. It is not real metadata. */
const LEGACY_PLACEHOLDER_VENUE = "Manually added";
const LEGACY_PLACEHOLDER_ABSTRACT = "No abstract provided.";

/** Best guess for a type from the old free-text venue. Anything unclear becomes "other". */
function inferType(venue: string | undefined): SourceType {
  if (!venue) return "other";
  if (/\b(conference|proceedings|workshop|symposium|advances in|naacl|acl|emnlp|icml|iclr|neurips|nips|cvpr)\b/i.test(venue)) return "conference-paper";
  if (/\b(journal|nature|science|transactions|letters|review)\b/i.test(venue)) return "journal-article";
  return "other";
}

/**
 * Reads a version 1 or 2 record (authors as strings, a required venue and year) and upgrades it.
 * The id is kept as is, so every existing `data-citation="S1"` keeps pointing at the same record.
 */
export function fromLegacySource(v: unknown, fallbackTime: number): Source | null {
  if (!isObject(v) || !isString(v.id) || !v.id.trim() || !isString(v.title) || !v.title.trim() || !Array.isArray(v.authors)) return null;
  const authors = v.authors.filter(isString).map(parseAuthorName).filter((a): a is Author => a !== null);
  const venue = isString(v.venue) && v.venue.trim() && v.venue !== LEGACY_PLACEHOLDER_VENUE ? v.venue : undefined;
  const abstract = isString(v.abstract) && v.abstract.trim() && v.abstract !== LEGACY_PLACEHOLDER_ABSTRACT ? v.abstract : undefined;
  const source: Source = {
    id: v.id,
    type: inferType(venue),
    title: v.title,
    authors,
    createdAt: fallbackTime,
    updatedAt: fallbackTime,
  };
  return assign(source, {
    containerTitle: venue,
    year: typeof v.year === "number" && Number.isInteger(v.year) ? v.year : undefined,
    abstract,
    pageCount: optInt(v.pages),
  });
}
