import type { FlagReason } from "../types";

const AUTHOR_YEAR = /\((?:[A-Z][\p{L}'’-]+(?:\s+(?:et al\.|and|&)\s*(?:[A-Z][\p{L}'’-]+)?)?,?\s+)(?:19|20)\d{2}[a-z]?(?:,\s*pp?\.\s*\d+(?:[-–]\d+)?)?\)/gu;
const PAGE_REF = /\b(?:pp?\.|pages?)\s*\d+(?:\s*[-–]\s*\d+)?/gi;

/** Author-year citations and page numbers written as free text. They are never trusted, only flagged. */
export function findFreeTextReferences(text: string): { reason: FlagReason; raw: string; at: number }[] {
  const out: { reason: FlagReason; raw: string; at: number }[] = [];
  const authorSpans: [number, number][] = [];
  for (const m of text.matchAll(AUTHOR_YEAR)) {
    out.push({ reason: "free_text_reference", raw: m[0], at: m.index! + m[0].length });
    authorSpans.push([m.index!, m.index! + m[0].length]);
  }
  for (const m of text.matchAll(PAGE_REF)) {
    if (authorSpans.some(([a, b]) => m.index! >= a && m.index! < b)) continue;
    out.push({ reason: "free_text_page", raw: m[0], at: m.index! + m[0].length });
  }
  return out.sort((a, b) => a.at - b.at);
}

