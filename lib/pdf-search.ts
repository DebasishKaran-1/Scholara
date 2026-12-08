/** Search over the extracted text of one PDF. Pure. Each result names its page, so it can always be traced back. */

export interface PdfMatch {
  /** 1-based page number. */
  page: number;
  /** Which match this is on its page, starting at 0. */
  index: number;
  /** A few words around the match, with the match itself at `snippet.slice(matchStart, matchEnd)`. */
  snippet: string;
  matchStart: number;
  matchEnd: number;
}

export const MAX_MATCHES = 500;
const CONTEXT = 48;

/** Lower-case, accents removed, soft hyphens dropped, whitespace collapsed. Length-preserving per character is NOT required. */
export const foldText = (s: string): string =>
  s.normalize("NFD").replace(/[̀-ͯ­]/g, "").toLowerCase().replace(/\s+/g, " ");

/** The match at `at` in folded page text, with a few words of context. Shared by searchPages and searchPagesWindow. */
function matchAt(hay: string, at: number, length: number, page: number, index: number): PdfMatch {
  const start = Math.max(0, at - CONTEXT);
  const end = Math.min(hay.length, at + length + CONTEXT);
  const lead = start > 0 ? "…" : "";
  const snippet = `${lead}${hay.slice(start, end)}${end < hay.length ? "…" : ""}`;
  return { page, index, snippet, matchStart: lead.length + (at - start), matchEnd: lead.length + (at - start) + length };
}

/**
 * Finds `query` in each page. All words must appear as one phrase (case, accents and line breaks ignored).
 * Stops at MAX_MATCHES and reports that it did.
 */
export function searchPages(pages: readonly string[], query: string): { matches: PdfMatch[]; truncated: boolean } {
  const needle = foldText(query).trim();
  if (!needle) return { matches: [], truncated: false };
  const matches: PdfMatch[] = [];
  for (let p = 0; p < pages.length; p++) {
    // Fold per page; the snippet is cut from the folded text so offsets always agree.
    const hay = foldText(pages[p]);
    let from = 0;
    let index = 0;
    for (;;) {
      const at = hay.indexOf(needle, from);
      if (at === -1) break;
      if (matches.length >= MAX_MATCHES) return { matches, truncated: true };
      matches.push(matchAt(hay, at, needle.length, p + 1, index++));
      from = at + Math.max(1, needle.length);
    }
  }
  return { matches, truncated: false };
}

/**
 * Like searchPages, but counts every match and builds snippets only for the first `limit`. The numbering (page, index on
 * the page) is identical to searchPages, so a hit opens on the same match in the reader. Used by the library-wide search,
 * which shows a few matches per file and pages through the rest on request; the reader keeps using searchPages.
 */
export function searchPagesWindow(pages: readonly string[], query: string, limit: number): { matches: PdfMatch[]; total: number } {
  const needle = foldText(query).trim();
  if (!needle) return { matches: [], total: 0 };
  const matches: PdfMatch[] = [];
  let total = 0;
  for (let p = 0; p < pages.length; p++) {
    const hay = foldText(pages[p]);
    let from = 0;
    let index = 0;
    for (;;) {
      const at = hay.indexOf(needle, from);
      if (at === -1) break;
      if (matches.length < limit) matches.push(matchAt(hay, at, needle.length, p + 1, index));
      index++;
      total++;
      from = at + Math.max(1, needle.length);
    }
  }
  return { matches, total };
}

/**
 * Turns text selected in the reader into an excerpt. Lines that were only wrapped by the page layout are joined with a
 * space; blank lines (paragraph breaks) are kept as one blank line. Words are never changed, and hyphens are left alone.
 */
export function cleanSelection(raw: string): string {
  const text = raw.replace(/\r\n?/g, "\n").replace(/­/g, "").replace(/[​﻿]/g, "");
  return text
    .split(/\n\s*\n/)
    .map((para) => para.replace(/\s*\n\s*/g, " ").replace(/[ \t ]+/g, " ").trim())
    .filter(Boolean)
    .join("\n\n");
}

export const clampPage = (page: number, pageCount: number): number => (Number.isFinite(page) ? Math.min(Math.max(Math.trunc(page), 1), Math.max(pageCount, 1)) : 1);
