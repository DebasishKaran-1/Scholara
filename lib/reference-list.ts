import { citedSourceIds } from "./citations";
import { formatReference, initials, titleSortKey, type FormattedReference } from "./reference-format";
import { normaliseTitle } from "./sources";
import type { Segment } from "./citation-style";
import type { Source, SourceId } from "./types";

/**
 * The reference list of one document, derived on demand from its citations and the current library.
 * Nothing here is stored: the list is a pure function of (document HTML, source records), so it can
 * never be out of date with either.
 */

export interface ReferenceEntry extends FormattedReference {
  id: SourceId;
  source: Source;
  /** Cited, but soft-deleted: the record still exists, so the reference is still printed. */
  deleted: boolean;
  /** "a", "b", ... when another reference has the same authors and year. */
  suffix: string;
  /** Facts the reader should know about this entry, such as a year suffix. */
  notes: string[];
}

export interface ReferenceList {
  entries: ReferenceEntry[];
  /** Cited ids that have no record at all. They cannot be formatted. */
  unresolved: SourceId[];
}

/* ---------- ordering ---------- */

/** Letter by letter: accents, case, spaces and punctuation are ignored ("MacDonald" = "Mac Donald"). */
const letters = (s: string): string => normaliseTitle(s).replace(/\s+/g, "");

/**
 * One key per author, family name first and then initials, so "Smith, J." sorts before "Smith, K.".
 * A work with no author is keyed by its title (ignoring a leading A, An or The) in the author slot.
 */
export function authorKeys(s: Source): string[] {
  const keys = s.authors.filter((a) => a.family.trim()).map((a) => letters(`${a.family} ${initials(a.given)}`));
  return keys.length > 0 ? keys : [titleSortKey(s.title)];
}

const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * APA 7 order: by first author, then second author and so on (a shorter author list that is a prefix
 * of a longer one comes first, so a single-author work precedes the same author's group work), then
 * by year ("n.d." first, then oldest to newest), then by title, then by id so the order is stable.
 */
export function compareReferences(a: Source, b: Source): number {
  const ka = authorKeys(a);
  const kb = authorKeys(b);
  for (let n = 0; n < Math.min(ka.length, kb.length); n++) {
    const c = compareStrings(ka[n], kb[n]);
    if (c !== 0) return c;
  }
  if (ka.length !== kb.length) return ka.length - kb.length;
  const ya = a.year ?? -Infinity;
  const yb = b.year ?? -Infinity;
  if (ya !== yb) return ya < yb ? -1 : 1;
  return compareStrings(titleSortKey(a.title), titleSortKey(b.title)) || compareStrings(a.id, b.id);
}

/** a, b, ... z, aa, ab ... */
function letterSuffix(n: number): string {
  let s = "";
  for (let x = n; x >= 0; x = Math.floor(x / 26) - 1) s = String.fromCharCode(97 + (x % 26)) + s;
  return s;
}

const groupKey = (s: Source) => `${authorKeys(s).join("|")}::${s.year ?? "n.d."}`;

/* ---------- building ---------- */

/** The distinct sources cited in this HTML, formatted and in APA order. */
export function buildReferenceList(html: string, lookup: (id: SourceId) => Source | undefined): ReferenceList {
  const found: Source[] = [];
  const unresolved: SourceId[] = [];
  for (const id of citedSourceIds(html)) {
    const s = lookup(id);
    if (s) found.push(s);
    else unresolved.push(id);
  }
  found.sort(compareReferences);

  // Same authors and same year: APA labels the years 2020a, 2020b in title order.
  const sizes = new Map<string, number>();
  for (const s of found) sizes.set(groupKey(s), (sizes.get(groupKey(s)) ?? 0) + 1);
  const seen = new Map<string, number>();

  const entries = found.map((s): ReferenceEntry => {
    const key = groupKey(s);
    const shared = (sizes.get(key) ?? 0) > 1;
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    const suffix = shared ? letterSuffix(n) : "";
    const year = s.year !== undefined ? String(s.year) : "n.d.";
    const label = suffix ? (s.year !== undefined ? `${year}${suffix}` : `${year}-${suffix}`) : undefined;
    const f = formatReference(s, label);
    return {
      ...f,
      id: s.id,
      source: s,
      deleted: s.deletedAt !== undefined,
      suffix,
      notes: suffix ? [`Same author and year as another reference, so APA labels the year ${label}. In-text citations do not show the letter yet.`] : [],
    };
  });
  return { entries, unresolved };
}

/* ---------- copying ---------- */

/** Plain text: one paragraph per reference, blank line between, no manual line breaks (so a hanging indent can be applied). */
export const referencesPlainText = (entries: readonly ReferenceEntry[]): string => entries.map((e) => e.text).join("\n\n");

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const segHtml = (segs: readonly Segment[]) => segs.map((s) => (s.italic ? `<i>${esc(s.text)}</i>` : esc(s.text))).join("");

/** Rich text for pasting into a word processor: italics kept and a 0.5in hanging indent on every paragraph. */
export const referencesHtml = (entries: readonly ReferenceEntry[]): string =>
  entries.map((e) => `<p style="margin:0 0 0 0.5in;text-indent:-0.5in;line-height:2">${segHtml(e.segments)}</p>`).join("");
