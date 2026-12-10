import type { StatementClass } from "../types";
import { looksLikeFact } from "./checks";

/**
 * Sentence boundaries and statements (M4-C, plan 5.1 and 5.1.2). Pure and deterministic; works on the answer text with the
 * citation markers removed, plus the offsets where marker groups were. It is NOT natural-language sentence detection:
 * the abbreviation list is closed and English-centred, and the rules are documented in the plan with their limitations.
 * Boundaries decide only how many sentences a statement has and where uncited sentences split; they never decide whether
 * a citation is valid.
 */

const ABBREVIATIONS = new Set(["et al", "e.g", "i.e", "cf", "vs", "etc", "fig", "figs", "eq", "no", "nos", "vol", "pp", "p", "ch", "sec", "approx", "ca", "dr", "mr", "mrs", "ms", "prof"]);
const LETTER_OR_DIGIT = /[\p{L}\d]/u;
const LOWER = /\p{Ll}/u;
const MAX_CLOSERS = 4;

export interface Boundary {
  /** Start of the terminal run. */
  ts: number;
  /** End: after the terminal run and the closing delimiters. */
  end: number;
  /** Decided with look-ahead (a next character exists, the paragraph ended, or the answer is final). */
  closed: boolean;
}

interface Scan {
  boundaries: Boundary[];
  /** A quotation or bracket is still open at the end of the scanned text. */
  openAtEnd: boolean;
}

const isHSpace = (c: string | undefined) => c === " " || c === "\t";

/** Steps 1–4 of plan 5.1.2 for one paragraph `text.slice(ps, pe)`. `agnostic` switches step 4.1 off (the unbalanced-quote fallback). */
function scanParagraph(text: string, ps: number, pe: number, ended: boolean, final: boolean, agnostic: boolean): Scan {
  const boundaries: Boundary[] = [];
  let q = 0; // straight-quote parity
  let cd = 0; // curly double quotes
  let sd = 0; // curly single quotes
  let p = 0;
  let b = 0;
  let c = 0;
  const decided = final || ended;
  const open = () => q === 1 || cd > 0 || sd > 0 || p > 0 || b > 0 || c > 0;
  let i = ps;
  while (i < pe) {
    const ch = text[i];
    if (ch === '"') q ^= 1;
    else if (ch === "“") cd++;
    else if (ch === "”") cd = Math.max(0, cd - 1);
    else if (ch === "‘") sd++;
    else if (ch === "’") sd = Math.max(0, sd - 1);
    else if (ch === "(") p++;
    else if (ch === ")") p = Math.max(0, p - 1);
    else if (ch === "[") b++;
    else if (ch === "]") b = Math.max(0, b - 1);
    else if (ch === "{") c++;
    else if (ch === "}") c = Math.max(0, c - 1);

    if (ch === "…") {
      i++;
      continue;
    }
    if (ch !== "." && ch !== "!" && ch !== "?") {
      i++;
      continue;
    }
    // 2. terminal run
    let j = i + 1;
    while (j < pe && (text[j] === "." || text[j] === "!" || text[j] === "?")) j++;
    const run = text.slice(i, j);
    if (/^\.{2,}$/.test(run)) {
      i = j; // ellipsis
      continue;
    }
    // What follows the run (for the end-of-paragraph exceptions below).
    let m = j;
    while (m < pe && isHSpace(text[m])) m++;
    const atEnd = m >= pe;
    if (run === ".") {
      const next = text[j];
      if (next !== undefined && /\d/.test(next)) {
        i = j; // decimal
        continue;
      }
      if (next !== undefined && LETTER_OR_DIGIT.test(next)) {
        i = j; // internal dot: U.S.A, e.g, file.txt, v2.1
        continue;
      }
      if (!atEnd) {
        const before = text.slice(ps, i);
        const word = /([A-Za-z][A-Za-z.]*)$/.exec(before)?.[1]?.toLowerCase();
        const abbreviation = word !== undefined && (ABBREVIATIONS.has(word) || (word === "al" && /\bet\s+al$/i.test(before)));
        const initial = /(?:^|[\s(."“])[A-Z]$/.test(before);
        const listMarker = /^\s*(?:\d+|[A-Za-z])$/.test(before);
        if (abbreviation || initial || listMarker) {
          i = j;
          continue;
        }
      }
    }
    // 3. closing delimiters
    let k = j;
    let n = 0;
    while (n < MAX_CLOSERS && k < pe) {
      const d = text[k];
      if (d === '"') {
        if (q !== 1) break; // an opening quotation mark, not a closer
        q = 0;
      } else if (d === "”") cd = Math.max(0, cd - 1);
      else if (d === "»") {
        /* closer, no state */
      } else if (d === "’") {
        if (sd <= 0) break;
        sd--;
      } else if (d === ")") p = Math.max(0, p - 1);
      else if (d === "]") b = Math.max(0, b - 1);
      else if (d === "}") c = Math.max(0, c - 1);
      else break;
      k++;
      n++;
    }
    // 4. boundary test
    if (!agnostic && open()) {
      i = k;
      continue;
    }
    m = k;
    while (m < pe && isHSpace(text[m])) m++;
    if (m >= pe) {
      boundaries.push({ ts: i, end: k, closed: decided });
    } else if (m === k && LETTER_OR_DIGIT.test(text[k])) {
      /* attached to the next word: not a boundary */
    } else if (m > k && LOWER.test(text[m])) {
      /* a continuation ("Is it effective?" he asked) */
    } else {
      boundaries.push({ ts: i, end: k, closed: true });
    }
    i = k;
  }
  return { boundaries, openAtEnd: open() };
}

/** A group of adjacent markers at one place in the text (`[P2][P5]`, `[P2][AI]`). */
export interface MarkGroup {
  /** Offset in the marker-free text where the group stood. */
  at: number;
  /** Valid passage markers ("P2"), in order. */
  markers: string[];
  /** A valid [AI] tag is in the group. */
  ai: boolean;
}

export interface Segment {
  from: number;
  to: number;
  cls: StatementClass;
  markers: string[];
  sentences: number;
  mayStateFact: boolean;
  /** The marker group this statement belongs to (its `at`); absent for uncited sentences. */
  groupAt?: number;
  /** Cannot change with more text (or the answer is final). */
  closed: boolean;
}

const skipWs = (t: string, i: number, end: number) => {
  while (i < end && /\s/.test(t[i])) i++;
  return i;
};

/** Paragraphs: runs of text between line breaks (plan 5.1.2: a line break is a hard boundary and resets all state). */
function paragraphs(text: string): { ps: number; pe: number }[] {
  const out: { ps: number; pe: number }[] = [];
  let ps = 0;
  for (const m of text.matchAll(/\n+/g)) {
    out.push({ ps, pe: m.index! });
    ps = m.index! + m[0].length;
  }
  out.push({ ps, pe: text.length });
  return out;
}

/** Merges markers that stand next to each other (only spaces or tabs between) into groups, sorted by position. */
export function groupMarkers(text: string, marks: readonly { at: number; marker: string }[]): MarkGroup[] {
  const sorted = [...marks].sort((a, b) => a.at - b.at);
  const groups: MarkGroup[] = [];
  for (const m of sorted) {
    const last = groups.at(-1);
    const joins = last && (last.at === m.at || /^[ \t]*$/.test(text.slice(last.at, m.at)));
    const g = joins ? last! : { at: m.at, markers: [], ai: false };
    if (!joins) groups.push(g);
    if (m.marker === "AI") g.ai = true;
    else g.markers.push(m.marker);
  }
  return groups;
}

/**
 * Splits an answer into statements (plan 5.1, 5.2). `final` is true once the stream is over; until then a statement is only
 * reported `closed` when more text cannot change it, so that streaming and finished segmentation agree.
 */
/**
 * How much of the text is made of FINISHED sentences (plan 8.4): every earlier paragraph, and in the last paragraph up to the end
 * of the last sentence whose end is confirmed by look-ahead. Text in an open quotation or bracket, and the sentence still being
 * written, are not included. When `final` is true the whole text is finished.
 */
export function finishedLength(text: string, final: boolean): number {
  if (final) return text.length;
  const paras = paragraphs(text);
  let done = 0;
  paras.forEach(({ ps, pe }, pi) => {
    if (pi < paras.length - 1) {
      done = Math.max(done, pe);
      return;
    }
    const scan = scanParagraph(text, ps, pe, false, false, false);
    for (const b of scan.boundaries) if (b.closed) done = Math.max(done, b.end);
  });
  return done;
}

export function segmentAnswer(text: string, groups: readonly MarkGroup[], final: boolean): Segment[] {
  const out: Segment[] = [];
  const paras = paragraphs(text);
  paras.forEach(({ ps, pe }, pi) => {
    const ended = final || pi < paras.length - 1;
    let scan = scanParagraph(text, ps, pe, ended, final, false);
    if (scan.openAtEnd && ended) scan = scanParagraph(text, ps, pe, ended, final, true); // unbalanced quotation: fallback
    const holdBack = scan.openAtEnd && !ended; // a later closing mark could change this paragraph
    const bs = scan.boundaries;
    const mine = groups.filter((g) => g.at >= ps && g.at <= pe && (pi === paras.length - 1 || g.at < paras[pi + 1].ps));
    let prevTo = ps;
    const push = (from: number, to: number, g: MarkGroup | null, closed: boolean) => {
      const body = text.slice(from, to);
      let sentences = bs.filter((x) => x.end > from && x.end <= to).length;
      const lastEnd = Math.max(from, ...bs.filter((x) => x.end > from && x.end <= to).map((x) => x.end));
      if (text.slice(lastEnd, to).trim()) sentences++;
      sentences = Math.max(1, sentences);
      const markers = g ? g.markers : [];
      const cls: StatementClass = g ? (g.ai ? "interpretation" : sentences >= 2 ? "cited_group" : "cited") : "uncited";
      out.push({ from, to, cls, markers, sentences, mayStateFact: markers.length === 0 && looksLikeFact(body), ...(g ? { groupAt: g.at } : {}), closed: closed && !holdBack });
    };
    for (const g of mine) {
      if (!text.slice(ps, g.at).trim()) continue; // a marker with no text before it in its paragraph: no statement
      const before = [...bs].reverse().find((x) => x.end <= g.at && /^[ \t]*$/.test(text.slice(x.end, g.at)));
      const after = before ? undefined : bs.find((x) => x.ts >= g.at && /^[ \t]*$/.test(text.slice(g.at, x.ts)));
      const attached = before ?? after;
      const to = attached ? attached.end : g.at;
      const from = skipWs(text, prevTo, pe);
      if (from >= to) continue;
      const lookahead = text.slice(Math.max(to, g.at), pe).trim().length > 0;
      push(from, to, g, ended || (attached ? attached.closed : lookahead));
      prevTo = to;
    }
    // Sentences after the last marker group: uncited, one per sentence. Final only when the paragraph has ended.
    let start = skipWs(text, prevTo, pe);
    for (const x of bs.filter((x) => x.end > prevTo)) {
      if (x.end <= start) continue;
      push(start, x.end, null, ended);
      start = skipWs(text, x.end, pe);
    }
    if (start < pe && text.slice(start, pe).trim()) push(start, pe, null, ended);
  });
  // Only a prefix of closed statements may be reported as final.
  let seenOpen = false;
  return out.map((s) => {
    if (!s.closed) seenOpen = true;
    return seenOpen ? { ...s, closed: false } : s;
  });
}
