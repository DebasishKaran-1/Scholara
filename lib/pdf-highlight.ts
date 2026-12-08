import { foldText } from "./pdf-search";

/**
 * Finds text inside the reader's text layer so it can be highlighted. Pure: it works on the list of text pieces the layer
 * holds, not on the DOM, and returns positions (piece number and offset) that the reader turns into Ranges.
 *
 * It folds text exactly like searchPages does (case, accents, soft hyphens and whitespace ignored; a line end counts as a
 * space), so the n-th match here is the n-th match searchPages reports for the same page.
 */

export interface TextPiece {
  text: string;
  /** True when a line ends right after this piece (the layer puts a <br> there). */
  lineEnd: boolean;
}

export interface HighlightRange {
  startPiece: number;
  startOffset: number;
  endPiece: number;
  endOffset: number;
}

interface Origin {
  piece: number;
  start: number;
  end: number;
}

const foldChar = (ch: string): string => ch.normalize("NFD").replace(/[̀-ͯ­]/g, "").toLowerCase();

/** The folded text of all pieces, with, for every folded character, where it came from. */
export function foldPieces(pieces: readonly TextPiece[]): { folded: string; origins: Origin[] } {
  let folded = "";
  const origins: Origin[] = [];
  const push = (s: string, o: Origin) => {
    for (const c of s) {
      if (/\s/.test(c)) {
        if (folded.endsWith(" ")) continue; // runs of whitespace are one space
        folded += " ";
      } else folded += c;
      origins.push(o);
    }
  };
  pieces.forEach((piece, i) => {
    let at = 0;
    for (const ch of piece.text) {
      push(foldChar(ch), { piece: i, start: at, end: at + ch.length });
      at += ch.length;
    }
    if (piece.lineEnd) push(" ", { piece: i, start: piece.text.length, end: piece.text.length });
  });
  return { folded, origins };
}

/** Every non-overlapping occurrence of `query`, in reading order. Empty when the query is blank. */
export function findInPieces(pieces: readonly TextPiece[], query: string, max = 500): HighlightRange[] {
  const needle = foldText(query).trim();
  if (!needle) return [];
  const { folded, origins } = foldPieces(pieces);
  const out: HighlightRange[] = [];
  let from = 0;
  while (out.length < max) {
    const at = folded.indexOf(needle, from);
    if (at === -1) break;
    // A match never starts or ends on the synthetic space a line end adds.
    const first = origins[at];
    const last = origins[at + needle.length - 1];
    out.push({ startPiece: first.piece, startOffset: first.start, endPiece: last.piece, endOffset: last.end });
    from = at + Math.max(1, needle.length);
  }
  return out;
}

/**
 * The text to look for when opening evidence at its PDF page: the whole excerpt, and if the user has edited it so that it no
 * longer appears verbatim, its first words. Returns candidates in order of preference; the caller uses the first that matches.
 */
export function excerptCandidates(excerpt: string): string[] {
  const words = excerpt.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const out = [words.join(" ")];
  for (const n of [12, 6]) if (words.length > n) out.push(words.slice(0, n).join(" "));
  return out;
}
