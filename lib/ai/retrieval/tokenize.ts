/**
 * Word splitting for keyword retrieval. Case, accents and punctuation are ignored, as in the Sources library search.
 * Very common English words are dropped so they do not dominate the ranking. No stemming: deliberate and predictable.
 */

const STOP = new Set(
  "a an and are as at be been but by can could did do does for from had has have how i if in into is it its may more most no not of on or our should so such than that the their them then there these they this those to was we were what when where which while who whom why will with would you your about also between both each other over under very".split(
    " ",
  ),
);

export function tokenize(text: string): string[] {
  const folded = text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  const out: string[] = [];
  for (const m of folded.matchAll(/[\p{L}\p{N}]+/gu)) {
    const w = m[0];
    if (w.length < 2 && !/\d/.test(w)) continue;
    if (STOP.has(w)) continue;
    out.push(w);
  }
  return out;
}

/** Distinct query terms, in order. */
export const queryTerms = (q: string): string[] => [...new Set(tokenize(q))];
