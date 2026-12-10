/**
 * Text normalisation shared by the quotation check, the number check and the change-detection fingerprints (plan 6.2).
 * Applied identically to the answer's words and the passage text before comparing. Pure; no DOM; safe on the server.
 */

/** Unicode NFKC, quote/dash/space styles unified, soft hyphens and line-end hyphenation removed, case folded. */
export function normalizeText(t: string): string {
  let s = t.normalize("NFKC").replace(/­/g, "");
  s = s.replace(/[‘’‛′]/g, "'").replace(/[“”„‟«»″]/g, '"');
  s = s.replace(/[‐-―−]/g, "-");
  s = s.replace(/[  -​  　]/g, " ");
  s = s.replace(/\s+/g, " ").trim();
  // "inter- national" (a line-end hyphen after whitespace collapsing) → "international"
  s = s.replace(/(\p{L})- (\p{Ll})/gu, "$1$2");
  return s.toLowerCase();
}

/** Words of a normalised quotation: leading and trailing punctuation does not count (quotes often include the full stop). */
export const trimQuote = (s: string): string => normalizeText(s).replace(/^[\s.,;:!?"'()\[\]-]+|[\s.,;:!?"'()\[\]-]+$/g, "");

export const wordCount = (s: string): number => s.split(/\s+/).filter(Boolean).length;

const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * Does `haystack` contain `needle` once both are normalised, as WHOLE words? A match must begin and end on a word boundary of
 * the haystack, so "most patient" is not found in "most patients" (a changed word is a changed quotation).
 */
export const foldedIncludes = (haystack: string, needle: string): boolean => {
  const n = trimQuote(needle);
  if (n.length === 0) return false;
  const h = normalizeText(haystack);
  const needsLeft = WORD_CHAR.test(n[0]);
  const needsRight = WORD_CHAR.test(n[n.length - 1]);
  for (let i = h.indexOf(n); i !== -1; i = h.indexOf(n, i + 1)) {
    if (needsLeft && i > 0 && WORD_CHAR.test(h[i - 1])) continue;
    const end = i + n.length;
    if (needsRight && end < h.length && WORD_CHAR.test(h[end])) continue;
    return true;
  }
  return false;
};

const NUMBER = /(?<![\p{L}\d.,])(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s?(?:%|percent\b|per cent\b))?|(?<![\p{L}\d])\.\d+/giu;
const ORDINAL = /^\d+(?:st|nd|rd|th)$/i;

/**
 * Numeric tokens of a text, normalised: thousands separators removed, "%", "percent" and "per cent" unified to "%". Ordinals ("3rd")
 * are skipped. A token is the whole number, so "12" never matches "120".
 */
export function numberTokens(text: string): string[] {
  const out: string[] = [];
  const t = text.normalize("NFKC");
  for (const m of t.matchAll(NUMBER)) {
    const end = (m.index ?? 0) + m[0].length;
    if (ORDINAL.test(m[0] + (/^(?:st|nd|rd|th)\b/i.exec(t.slice(end))?.[0] ?? ""))) continue;
    const pct = /%|percent|per cent/i.test(m[0]);
    const num = m[0].replace(/\s?(?:%|percent|per cent)/i, "").replace(/,/g, "");
    out.push(pct ? `${num}%` : num);
  }
  return out;
}
