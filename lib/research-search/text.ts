import { foldText } from "../pdf-search";
import { normaliseTitle } from "../sources";

/**
 * Text matching shared by the unified research search. Pure, no DOM.
 *
 * Two kinds of matching are used, on purpose:
 * - exact phrase (PDF text, evidence excerpts, evidence notes): the folded query must appear as one run of text. This is
 *   what the PDF reader does, and it lets every result highlight exactly what matched.
 * - all words, any order (source metadata): every word of the query must appear somewhere in the source's fields, as in
 *   the Sources library search, so "smith 2020" finds Smith's 2020 paper.
 * The Evidence tab's own filter keeps its all-words matching (lib/evidence.ts); unified search does not change it.
 */

/** A piece of displayed text; `hit` marks what matched. */
export interface Segment {
  text: string;
  hit: boolean;
}

const MARKS = /[̀-ͯ­]/g;
const SPACE = /\s/;

/**
 * Folds like foldText (case, accents, soft hyphens and whitespace runs ignored), and remembers for every folded character
 * the index of the original character it came from, so a match found in folded text can be shown in the original.
 */
export function foldMapped(s: string): { text: string; map: number[] } {
  let text = "";
  const map: number[] = [];
  let lastSpace = false;
  for (let i = 0; i < s.length; ) {
    const ch = String.fromCodePoint(s.codePointAt(i)!);
    if (SPACE.test(ch)) {
      if (!lastSpace) {
        text += " ";
        map.push(i);
        lastSpace = true;
      }
    } else {
      const f = ch.normalize("NFD").replace(MARKS, "").toLowerCase();
      for (let k = 0; k < f.length; k++) {
        text += f[k];
        map.push(i);
      }
      if (f.length > 0) lastSpace = false;
    }
    i += ch.length;
  }
  map.push(s.length);
  return { text, map };
}

/** The phrase to look for: the query folded and trimmed. Empty when there is nothing to search. */
export const phraseOf = (query: string): string => foldText(query).trim();

/** Words for all-words matching: letters and digits only, as the library search splits them. */
export const wordsOf = (query: string): string[] => normaliseTitle(query).split(" ").filter(Boolean);

/** How many times `phrase` (already folded) occurs in folded `hay`, not overlapping. */
export function countPhrase(hay: string, phrase: string): number {
  if (!phrase) return 0;
  let n = 0;
  for (let at = hay.indexOf(phrase); at !== -1; at = hay.indexOf(phrase, at + Math.max(1, phrase.length))) n++;
  return n;
}

const CONTEXT = 60;
const tidy = (s: string) => s.replace(/\s+/g, " ");

/**
 * The first occurrence of `query` in `original`, with some context, as segments in the original's own spelling.
 * Null when the phrase does not occur.
 */
export function phraseSnippet(original: string, query: string, context = CONTEXT): Segment[] | null {
  const needle = foldMapped(query).text.trim();
  if (!needle) return null;
  const { text, map } = foldMapped(original);
  const at = text.indexOf(needle);
  if (at === -1) return null;
  const start = map[at];
  const end = map[at + needle.length] ?? original.length;
  const from = Math.max(0, start - context);
  const to = Math.min(original.length, end + context);
  const before = `${from > 0 ? "…" : ""}${tidy(original.slice(from, start)).trimStart()}`;
  const after = `${tidy(original.slice(end, to)).trimEnd()}${to < original.length ? "…" : ""}`;
  return [
    ...(before ? [{ text: before, hit: false }] : []),
    { text: tidy(original.slice(start, end)), hit: true },
    ...(after ? [{ text: after, hit: false }] : []),
  ];
}

/** `original` with every occurrence of every word marked. Words are matched as in wordsOf (inside a word is enough). */
export function markWords(original: string, words: readonly string[]): { segments: Segment[]; found: Set<string> } {
  const { text, map } = foldMapped(original);
  const ranges: [number, number][] = [];
  const found = new Set<string>();
  for (const w of words) {
    for (let at = text.indexOf(w); at !== -1; at = text.indexOf(w, at + w.length)) {
      ranges.push([map[at], map[at + w.length] ?? original.length]);
      found.add(w);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const segments: Segment[] = [];
  let pos = 0;
  for (const [s, e] of ranges) {
    if (e <= pos) continue;
    const from = Math.max(s, pos);
    if (from > pos) segments.push({ text: original.slice(pos, from), hit: false });
    segments.push({ text: original.slice(from, e), hit: true });
    pos = e;
  }
  if (pos < original.length) segments.push({ text: original.slice(pos), hit: false });
  return { segments, found };
}
