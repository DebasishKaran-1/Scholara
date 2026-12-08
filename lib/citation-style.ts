import { normaliseTitle } from "./sources";
import type { CitationData, CitationMode } from "./citation-model";
import type { Source, SourceId, SourceType } from "./types";

/**
 * Citation rendering. Turns citation data plus the current source records into display text.
 *
 * `CitationStyle` is the extension point: APA 7 is the only style implemented. A future MLA or IEEE
 * style implements the same interface and is selected by id, without touching the editor, the
 * citation data or the source records.
 */

/** A run of text. Italics are carried separately so the editor can show them without HTML strings. */
export interface Segment {
  text: string;
  italic?: boolean;
}

/** One cited source as the style sees it. `source` is null when it cannot be found. */
export interface CitationEntry {
  id: SourceId;
  source: Source | null;
  /** Raw locator text exactly as the user typed it. */
  locator?: string;
  /** Text to show in place of a missing source (the cached label of a legacy citation). */
  fallbackLabel?: string;
}

export interface CitationStyle {
  id: string;
  name: string;
  formatInText(entries: readonly CitationEntry[], mode: CitationMode): Segment[];
}

export const segmentsText = (segments: readonly Segment[]): string => segments.map((s) => s.text).join("");

/* ---------- APA 7 helpers (exported so each rule can be tested on its own) ---------- */

const MINOR_WORDS = new Set(["a", "an", "the", "and", "but", "for", "nor", "or", "so", "yet", "as", "at", "by", "in", "of", "off", "on", "per", "to", "up", "via"]);

/**
 * APA title case for titles shown in the text: capitalise the first and last word, the first word
 * after a colon, and every word of four letters or more. Short articles, conjunctions and
 * prepositions stay lower case. Words that already carry capitals after their first letter
 * (BERT, GPT-3, iPhone) are left alone.
 */
export function toTitleCase(title: string): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  return words
    .map((word, i) => {
      if (/[A-Z]/.test(word.slice(1))) return word;
      const letters = word.replace(/[^\p{L}]/gu, "");
      const afterColon = i > 0 && /[:?!.]$/.test(words[i - 1]);
      const major = i === 0 || i === words.length - 1 || afterColon || letters.length >= 4 || !MINOR_WORDS.has(letters.toLowerCase());
      const idx = word.search(/\p{L}/u);
      if (idx === -1) return word;
      const head = word.slice(0, idx);
      const rest = word.slice(idx);
      return head + (major ? rest.charAt(0).toUpperCase() : rest.charAt(0).toLowerCase()) + rest.slice(1);
    })
    .join(" ");
}

/** Titles of standalone works are italic; titles of parts of a larger work are quoted. */
const QUOTED_TYPES: ReadonlySet<SourceType> = new Set(["journal-article", "conference-paper", "book-chapter", "preprint"]);

/** Long titles are cut to their first words (a heuristic: APA asks for a short form of the title). */
const SHORT_TITLE_WORDS = 4;
const SHORT_TITLE_THRESHOLD = 5;

function shortTitle(title: string): string {
  const words = title.trim().split(/\s+/);
  const trimmed = words.length > SHORT_TITLE_THRESHOLD ? words.slice(0, SHORT_TITLE_WORDS).join(" ") : words.join(" ");
  // A trailing colon or comma on a cut title would look like a typo once the year follows.
  return toTitleCase(trimmed.replace(/[:;,.\s]+$/, ""));
}

/** One author's name for in-text use: the family name only. An organisation has just a family name. */
const surname = (a: { family: string }) => a.family.trim();

/** `Smith`, `Smith & Jones` (`and` in narrative), `Smith et al.` Null when the source has no authors. */
export function authorText(source: Source, mode: CitationMode): string | null {
  const names = source.authors.map(surname).filter(Boolean);
  if (names.length === 0) return null;
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} ${mode === "narrative" ? "and" : "&"} ${names[1]}`;
  return `${names[0]} et al.`;
}

/**
 * Formats a locator the way APA writes it: a bare number is a page ("p. 5"), a number range is a
 * page range ("pp. 12–14", en dash), and anything else (a chapter, a paragraph, "p. 5" already
 * typed) is kept as the user wrote it.
 */
export function formatLocator(raw: string | undefined): string | null {
  const text = raw?.trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) return `p. ${text}`;
  const range = text.match(/^(\d+)\s*[-–—]\s*(\d+)$/);
  if (range) return `pp. ${range[1]}–${range[2]}`;
  return text;
}

/* ---------- APA 7 in-text citations ---------- */

interface Resolved {
  entry: CitationEntry & { source: Source };
  /** Author text, or null when the title stands in for the author. */
  author: string | null;
  /** Lower-case sort key: author, or the title when there is no author. */
  sortKey: string;
  year: string;
  /** Sort position of the year, with "n.d." first as APA lists it. */
  yearRank: number;
}

function resolve(entry: CitationEntry & { source: Source }, mode: CitationMode): Resolved {
  const author = authorText(entry.source, mode);
  const year = entry.source.year !== undefined ? String(entry.source.year) : "n.d.";
  return {
    entry,
    author,
    // Sorting uses the full author list, so "Smith & Jones" and "Smith et al." for different
    // papers do not interleave oddly, and the title for works that have no author.
    sortKey: normaliseTitle(author ?? entry.source.title),
    year,
    yearRank: entry.source.year ?? -Infinity,
  };
}

/** The author part as segments: names are plain; a title in place of an author is italic or quoted. */
function leadSegments(r: Resolved, mode: CitationMode, trailing: "comma" | "none"): Segment[] {
  if (r.author) return [{ text: r.author }];
  const title = shortTitle(r.entry.source.title);
  if (QUOTED_TYPES.has(r.entry.source.type)) {
    // American punctuation: the comma that follows a quoted title sits inside the quotation marks.
    return [{ text: trailing === "comma" && mode === "parenthetical" ? `“${title},”` : `“${title}”` }];
  }
  return [{ text: title, italic: true }];
}

const joinNarrative = (parts: Segment[][]): Segment[] => {
  if (parts.length === 1) return parts[0];
  const out: Segment[] = [];
  parts.forEach((p, i) => {
    if (i > 0) out.push({ text: parts.length === 2 ? " and " : i === parts.length - 1 ? ", and " : ", " });
    out.push(...p);
  });
  return out;
};

function missingText(entry: CitationEntry): string {
  return entry.fallbackLabel?.trim() || "missing source";
}

export const APA7: CitationStyle = {
  id: "apa7",
  name: "APA 7th edition",

  formatInText(entries, mode) {
    const found = entries.filter((e): e is CitationEntry & { source: Source } => e.source !== null).map((e) => resolve(e, mode));
    const missing = entries.filter((e) => e.source === null);

    // APA orders several works in one citation alphabetically by author, then by year.
    found.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.yearRank - b.yearRank));

    // Consecutive works by the same authors share one name: "Smith, 2018, 2020". A work with a
    // locator is never merged, because the locator belongs to that one year.
    interface Group { lead: Resolved; items: Resolved[] }
    const groups: Group[] = [];
    for (const r of found) {
      const last = groups[groups.length - 1];
      const mergeable = last && r.author !== null && last.lead.author === r.author && !formatLocator(r.entry.locator) && last.items.every((i) => !formatLocator(i.entry.locator));
      if (mergeable) last.items.push(r);
      else groups.push({ lead: r, items: [r] });
    }

    const withLocator = (years: string, items: Resolved[]) => {
      const loc = items.length === 1 ? formatLocator(items[0].entry.locator) : null;
      return loc ? `${years}, ${loc}` : years;
    };

    if (mode === "narrative") {
      const parts: Segment[][] = groups.map((g) => [
        ...leadSegments(g.lead, mode, "none"),
        { text: ` (${withLocator(g.items.map((i) => i.year).join(", "), g.items)})` },
      ]);
      for (const m of missing) parts.push([{ text: missingText(m) }]);
      return joinNarrative(parts);
    }

    const parts: Segment[][] = groups.map((g) => {
      const years = withLocator(g.items.map((i) => i.year).join(", "), g.items);
      // A quoted title carries its own comma inside the closing quotation mark.
      const quotedLead = !g.lead.author && QUOTED_TYPES.has(g.lead.entry.source.type);
      return [...leadSegments(g.lead, mode, "comma"), { text: quotedLead ? ` ${years}` : `, ${years}` }];
    });
    for (const m of missing) parts.push([{ text: missingText(m) }]);

    const out: Segment[] = [{ text: "(" }];
    parts.forEach((p, i) => {
      if (i > 0) out.push({ text: "; " });
      out.push(...p);
    });
    out.push({ text: ")" });
    return out;
  },
};

export const DEFAULT_STYLE: CitationStyle = APA7;

const STYLES: Record<string, CitationStyle> = { [APA7.id]: APA7 };
export const getStyle = (id: string): CitationStyle => STYLES[id] ?? DEFAULT_STYLE;

/* ---------- rendering a whole citation ---------- */

export type CitationState = "ok" | "deleted" | "missing";

export interface RenderedCitation {
  segments: Segment[];
  text: string;
  /** Worst state of any cited source: missing, then deleted, then ok. */
  state: CitationState;
}

export type SourceLookup = (id: SourceId) => Source | undefined;

/**
 * Renders a citation from its data and the current library. Called on every render, so a change to
 * a source's authors or year shows up in every citation of it. Never substitutes a source: an id
 * that cannot be found is shown as missing.
 */
export function renderCitation(data: CitationData, lookup: SourceLookup, style: CitationStyle = DEFAULT_STYLE): RenderedCitation {
  if (data.ids.length === 0) return { segments: [{ text: "missing source" }], text: "missing source", state: "missing" };
  let state: CitationState = "ok";
  const entries: CitationEntry[] = data.ids.map((id) => {
    const source = lookup(id) ?? null;
    if (!source) state = "missing";
    else if (source.deletedAt !== undefined && state === "ok") state = "deleted";
    return {
      id,
      source,
      locator: data.locators[id],
      // The cached label is only a fallback for a single unresolved source.
      fallbackLabel: !source && data.ids.length === 1 ? (data.label ?? undefined) : undefined,
    };
  });
  const segments = style.formatInText(entries, data.mode);
  return { segments, text: segmentsText(segments), state };
}
