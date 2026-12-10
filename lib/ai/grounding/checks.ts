import type { CheckCode, ClaimCheck } from "../types";
import { foldedIncludes, normalizeText, numberTokens, trimQuote, wordCount } from "./normalise";

/**
 * Deterministic checks on one statement (M4-C, plan 6.4). They compare the answer's words with the text that was SENT; they
 * never say a statement is correct or supported, and the strings below are the only check results anywhere in the product.
 */

/** The complete set of check results and their display strings (plan 6.4). The card, chips, tests and README import this table. */
export const CHECK_TEXT: Record<CheckCode, string> = {
  quote_in_cited: "Quotation found word-for-word.",
  quote_in_other: "Quotation found word-for-word in a different sent passage than the one cited.",
  quote_not_found: "Quotation not found in sent text.",
  figure_in_cited: "Number found in cited passage.",
  figure_not_found: "Number not found in cited passage.",
};

/** Codes that are shown as a chip beside the statement (the others appear only in the card). */
export const CHIP_CODES: ReadonlySet<CheckCode> = new Set(["quote_in_other", "quote_not_found", "figure_not_found"]);

export const MIN_QUOTE_WORDS = 4;
export const MAX_CHECKS_PER_STATEMENT = 12;

export interface QuotedSpan {
  /** Offsets within the statement text, including the quotation marks. */
  start: number;
  end: number;
  /** The words inside the marks. */
  inner: string;
}

/** Quotations in a text: straight pairs ("...") and curly pairs (“...”). Unbalanced marks are ignored. */
export function quotedSpans(text: string): QuotedSpan[] {
  const out: QuotedSpan[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "“") {
      const j = text.indexOf("”", i + 1);
      if (j > 0) {
        out.push({ start: i, end: j + 1, inner: text.slice(i + 1, j) });
        i = j + 1;
        continue;
      }
    } else if (c === '"') {
      const j = text.indexOf('"', i + 1);
      if (j > 0) {
        out.push({ start: i, end: j + 1, inner: text.slice(i + 1, j) });
        i = j + 1;
        continue;
      }
    }
    i++;
  }
  return out;
}

/** A quotation checked in pieces: an ellipsis or a bracketed insertion splits it (the usual way of quoting with omissions). */
export function quoteFragments(inner: string): string[] {
  return inner
    .split(/\[\s*(?:\.{3}|…)\s*\]|\[[^\]]*\]|\.{3}|…/)
    .map((f) => f.trim())
    .filter((f) => wordCount(trimQuote(f)) >= MIN_QUOTE_WORDS);
}

/** Whether a text contains a quotation long enough to be checked. */
export const hasCheckableQuote = (text: string): boolean => quotedSpans(text).some((q) => quoteFragments(q.inner).length > 0);

export interface SentPassage {
  marker: string;
  text: string;
  label: string;
}

const YEAR = /^(?:1[5-9]|20)\d\d$/;

/**
 * Checks the quotations and numbers of one CITED statement. `cited` are the passages its markers point to; `others` are the
 * other passages sent with the request. Returns neutral results; the browser derives from the matched passage's class whose
 * words they are (plan V5b).
 */
export function checkStatement(text: string, cited: readonly SentPassage[], others: readonly SentPassage[]): ClaimCheck[] {
  const checks: ClaimCheck[] = [];
  const seen = new Set<string>();
  const add = (c: ClaimCheck) => {
    const key = `${c.code}|${c.text}`;
    if (seen.has(key) || checks.length >= MAX_CHECKS_PER_STATEMENT) return;
    seen.add(key);
    checks.push(c);
  };

  // Quotations.
  const foundSpans: QuotedSpan[] = [];
  for (const q of quotedSpans(text)) {
    let allInCited = true;
    for (const frag of quoteFragments(q.inner)) {
      const inCited = cited.find((p) => foldedIncludes(p.text, frag));
      if (inCited) {
        add({ code: "quote_in_cited", text: frag, marker: inCited.marker });
        continue;
      }
      allInCited = false;
      const inOther = others.find((p) => foldedIncludes(p.text, frag));
      add(inOther ? { code: "quote_in_other", text: frag, marker: inOther.marker } : { code: "quote_not_found", text: frag });
    }
    if (allInCited && quoteFragments(q.inner).length > 0) foundSpans.push(q);
  }

  // Numbers: in the statement without quotations that were found in a cited passage (their digits are part of the quotation).
  let rest = text;
  for (const q of [...foundSpans].sort((a, b) => b.start - a.start)) rest = rest.slice(0, q.start) + " " + rest.slice(q.end);
  rest = rest.replace(/^\s*(?:\d+|[A-Za-z])[.)]\s/, ""); // a list marker is not a figure
  const have = new Set<string>();
  for (const p of cited) for (const t of numberTokens(p.text)) have.add(t);
  // Years that appear in the cited passages' labels ("Vaswani (2017)") are not figures of the claim.
  for (const p of cited) for (const t of numberTokens(p.label)) if (YEAR.test(t)) have.add(t);
  for (const t of new Set(numberTokens(rest))) add({ code: have.has(t) ? "figure_in_cited" : "figure_not_found", text: t });
  return checks;
}

/* ---------- the "may state a fact" flag (plan 5.2) ---------- */

const REPORTING = /\b(?:according to|studies show|research (?:shows|suggests|indicates)|found that|reported that|demonstrated that|evidence suggests|participants)\b/i;
const INSUFFICIENT = /\b(?:do(?:es)? not (?:contain|establish|say|mention|provide)|don't (?:contain|establish)|no passage|not enough|not sufficient|cannot be (?:answered|determined)|is not stated|are not stated)\b/i;
const AUTHOR_YEAR_OR_PAGE = /\((?:[A-Z][\p{L}'’-]+(?:\s+(?:et al\.|and|&)\s*(?:[A-Z][\p{L}'’-]+)?)?,?\s+)(?:19|20)\d{2}[a-z]?[^)]*\)|\b(?:pp?\.|pages?)\s*\d+/u;

/**
 * Whether a statement WITHOUT a citation looks like it states a fact: a number, a quotation of four or more words, an author-year
 * or page pattern, or a fixed reporting phrase. Skipped when the statement says the passages are insufficient. A documented
 * heuristic: it can flag a harmless sentence and miss a bare assertion. It is a flag, never a class.
 */
export function looksLikeFact(text: string): boolean {
  const t = text.trim();
  if (!t || INSUFFICIENT.test(normalizeText(t))) return false;
  const body = t.replace(/^\s*(?:\d+|[A-Za-z])[.)]\s/, "");
  if (numberTokens(body).length > 0) return true;
  if (hasCheckableQuote(t)) return true;
  if (AUTHOR_YEAR_OR_PAGE.test(t)) return true;
  return REPORTING.test(t);
}
