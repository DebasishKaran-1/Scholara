import { normaliseTitle } from "./sources";
import type { Segment } from "./citation-style";
import type { Author, Source } from "./types";

/**
 * APA 7 reference-list formatting for one source. Pure: no React, no DOM, no storage.
 *
 * Only metadata that exists on the source is used. A missing field is left out and reported through
 * `missingFields`, never filled in. Titles and journal names are printed as the user entered them:
 * the app does not re-case text it cannot judge.
 *
 * The data model has no editor field, so "In E. Editor (Ed.)," is not produced for chapters, and no
 * month or day, so dates are the year only. Both are listed as limitations rather than guessed.
 */

/* ---------- small text helpers ---------- */

/** Ensures a sentence ends with punctuation. A title that already ends in ? or ! keeps it. */
const endWith = (t: string): string => (/[.?!]$/.test(t) ? t : `${t}.`);
const needsPeriod = (t: string): boolean => !/[.?!]$/.test(t);

/** "436-444" and "436 – 444" become "436–444" (en dash). Anything else is kept as typed. */
export function formatPages(raw: string | undefined): { text: string; range: boolean } | null {
  const t = raw?.trim();
  if (!t) return null;
  const m = t.match(/^([A-Za-z]?\d+[A-Za-z]?)\s*[-–—]\s*([A-Za-z]?\d+[A-Za-z]?)$/);
  return m ? { text: `${m[1]}–${m[2]}`, range: true } : { text: t, range: false };
}

/** Given names to initials: "Yann" is "Y.", "John Ronald Reuel" is "J. R. R.", "Jean-Paul" is "J.-P.". */
export function initials(given: string | undefined): string {
  if (!given) return "";
  return given
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) =>
      part
        .split("-")
        .filter(Boolean)
        .map((p) => `${Array.from(p.replace(/\./g, ""))[0]?.toUpperCase() ?? ""}.`)
        .join("-"),
    )
    .join(" ");
}

/** One author as "Family, G. M." An organisation, or a name with no given name, is the family name alone. */
export const referenceAuthor = (a: Author): string => (a.given?.trim() ? `${a.family.trim()}, ${initials(a.given)}` : a.family.trim());

/**
 * The author block. One: "Smith, J." Two: "Smith, J., & Jones, K." Three to twenty: all listed, with
 * ", &" before the last. Twenty-one or more: the first nineteen, an ellipsis, then the last author.
 */
export function referenceAuthors(authors: readonly Author[]): string | null {
  const names = authors.filter((a) => a.family.trim()).map(referenceAuthor);
  if (names.length === 0) return null;
  if (names.length === 1) return names[0];
  if (names.length <= 20) return `${names.slice(0, -1).join(", ")}, & ${names[names.length - 1]}`;
  return `${names.slice(0, 19).join(", ")}, . . . ${names[names.length - 1]}`;
}

/** `https://doi.org/...` when there is a DOI, otherwise the URL. Null when neither exists. */
export const referenceLink = (s: Pick<Source, "doi" | "url">): string | null => (s.doi ? `https://doi.org/${s.doi}` : s.url ?? null);

/* ---------- segments ---------- */

const t = (text: string): Segment => ({ text });
const i = (text: string): Segment => ({ text, italic: true });

/** Merges neighbours with the same style so the output is short and easy to compare. */
function compact(segments: Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const s of segments) {
    if (!s.text) continue;
    const last = out[out.length - 1];
    if (last && !!last.italic === !!s.italic) last.text += s.text;
    else out.push({ ...s });
  }
  return out;
}

const SOURCE_TYPES_ITALIC_TITLE = new Set(["book", "website", "thesis", "report", "preprint", "other"]);

/** Fields a complete reference of this type normally has. Used for the visible "missing" warnings. */
function missingFields(s: Source): string[] {
  const out: string[] = [];
  if (s.authors.filter((a) => a.family.trim()).length === 0) out.push("author");
  if (s.year === undefined) out.push("year");
  if (!s.title.trim()) out.push("title");
  const no = (v: string | undefined) => !v?.trim();
  const link = !s.doi && !s.url;
  switch (s.type) {
    case "journal-article":
      if (no(s.containerTitle)) out.push("journal name");
      if (no(s.volume)) out.push("volume");
      if (no(s.pages)) out.push("pages");
      if (link) out.push("DOI or URL");
      break;
    case "conference-paper":
      if (no(s.containerTitle)) out.push("proceedings title");
      if (no(s.pages)) out.push("pages");
      break;
    case "book":
      if (no(s.publisher)) out.push("publisher");
      break;
    case "book-chapter":
      if (no(s.containerTitle)) out.push("book title");
      if (no(s.pages)) out.push("pages");
      if (no(s.publisher)) out.push("publisher");
      break;
    case "website":
      if (no(s.containerTitle)) out.push("site name");
      if (!s.url && !s.doi) out.push("URL");
      break;
    case "thesis":
      if (no(s.publisher)) out.push("institution");
      break;
    case "report":
      if (no(s.publisher)) out.push("publisher");
      break;
    case "preprint":
      if (no(s.containerTitle)) out.push("preprint server");
      if (link) out.push("DOI or URL");
      break;
    case "other":
      break;
  }
  return out;
}

export interface FormattedReference {
  segments: Segment[];
  text: string;
  /** Plain-language names of metadata the reference would normally include but the record lacks. */
  missing: string[];
}

/**
 * Formats one reference. `yearLabel` replaces the year when two works by the same authors share a
 * year, so the list can print "2020a" and "2020b". Defaults to the year, or "n.d.".
 */
export function formatReference(s: Source, yearLabel?: string): FormattedReference {
  const year = yearLabel ?? (s.year !== undefined ? String(s.year) : "n.d.");
  const authors = referenceAuthors(s.authors);
  const title = s.title.trim();
  const container = s.containerTitle?.trim();
  const publisher = s.publisher?.trim();
  const link = referenceLink(s);
  const pages = formatPages(s.pages);
  const italicTitle = SOURCE_TYPES_ITALIC_TITLE.has(s.type);

  const titleSegs = (extra = ""): Segment[] => {
    const tail = extra || (needsPeriod(title) ? "." : "");
    return italicTitle ? [i(title), t(tail)] : [t(`${title}${extra || (needsPeriod(title) ? "." : "")}`)];
  };

  // Everything after the title.
  let titleBlock: Segment[] = titleSegs();
  let rest: Segment[] = [];
  const linkSeg = link ? [t(link)] : [];
  const pageNote = pages ? ` (${pages.range ? "pp." : "p."} ${pages.text})` : "";

  switch (s.type) {
    case "journal-article": {
      const parts: Segment[] = [];
      if (container) parts.push(i(container));
      if (s.volume?.trim()) parts.push(t(container ? ", " : ""), i(s.volume.trim()));
      if (s.issue?.trim()) parts.push(t(`(${s.issue.trim()})`));
      if (pages) parts.push(t(`${parts.length ? ", " : ""}${pages.text}`));
      rest = parts.length ? [...parts, t(".")] : [];
      if (linkSeg.length) rest = [...rest, t(rest.length ? " " : ""), ...linkSeg];
      break;
    }
    case "conference-paper":
    case "book-chapter": {
      if (container) rest = [t("In "), i(container), t(`${pageNote}.`)];
      else if (pageNote) rest = [t(`${pageNote.trim()}.`)];
      if (publisher) rest = [...rest, t(`${rest.length ? " " : ""}${endWith(publisher)}`)];
      if (linkSeg.length) rest = [...rest, t(rest.length ? " " : ""), ...linkSeg];
      break;
    }
    case "book":
    case "report":
    case "other": {
      const src = publisher ?? (s.type === "other" ? container : undefined);
      if (src) rest = [t(endWith(src))];
      if (linkSeg.length) rest = [...rest, t(rest.length ? " " : ""), ...linkSeg];
      break;
    }
    case "website": {
      // The site name is left out when it is the author (APA: do not repeat it).
      const site = container && container !== authors && container !== authors?.replace(/\.$/, "") ? container : undefined;
      if (site) rest = [t(endWith(site))];
      if (linkSeg.length) rest = [...rest, t(rest.length ? " " : ""), ...linkSeg];
      break;
    }
    case "thesis": {
      titleBlock = titleSegs(` [Thesis${publisher ? `, ${publisher}` : ""}].`);
      rest = linkSeg;
      break;
    }
    case "preprint": {
      if (container) rest = [t(endWith(container))];
      if (linkSeg.length) rest = [...rest, t(rest.length ? " " : ""), ...linkSeg];
      break;
    }
  }

  const segments: Segment[] = authors
    ? [t(`${endWith(authors)} (${year}). `), ...titleBlock, ...(rest.length ? [t(" "), ...rest] : [])]
    : [...titleBlock, t(` (${year}).`), ...(rest.length ? [t(" "), ...rest] : [])];

  const out = compact(segments);
  return { segments: out, text: out.map((x) => x.text).join(""), missing: missingFields(s) };
}

/** Sort key for a title that stands in for an author: leading A, An and The are ignored. */
export const titleSortKey = (title: string): string => normaliseTitle(title).replace(/^(?:a|an|the)\s+/, "").replace(/\s+/g, "");
