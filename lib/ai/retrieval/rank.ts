import { queryTerms, tokenize } from "./tokenize";

/**
 * BM25 keyword ranking over candidate passages, weighted by query coverage, plus relationship boosts (approved decision A5: no embeddings, no stored
 * index; everything is computed in memory per question). Deterministic: equal scores keep their input order.
 */

export interface Rankable {
  text: string;
  /** Extra searchable text that is not sent (for example a source's authors), weighted like the text. */
  keywords?: string;
  /** Multiplier for passages related to the active document (attached, linked or cited). 1 = no boost. */
  boost?: number;
  /** Always included first, whatever the score (the user's selection). */
  pinned?: boolean;
}

export interface Ranked<T> {
  item: T;
  score: number;
}

const K1 = 1.2;
const B = 0.75;

export interface RankOptions {
  /**
   * Extra query text at a lower weight (M4-B: the previous question in the conversation, so that a follow-up such as
   * "what about its limitations?" still finds the earlier topic). Its terms count at SECONDARY_WEIGHT, both for the
   * score and for coverage. Terms already in the main query keep their full weight.
   */
  secondaryQuery?: string;
}

export const SECONDARY_WEIGHT = 0.5;

export function rankPassages<T extends Rankable>(query: string, items: readonly T[], opts: RankOptions = {}): Ranked<T>[] {
  const primary = queryTerms(query);
  const secondary = opts.secondaryQuery ? queryTerms(opts.secondaryQuery).filter((t) => !primary.includes(t)) : [];
  const terms = [...primary, ...secondary];
  const weight = (i: number) => (i < primary.length ? 1 : SECONDARY_WEIGHT);
  const totalWeight = primary.length + secondary.length * SECONDARY_WEIGHT;
  const docs = items.map((it) => tokenize(it.keywords ? `${it.text} ${it.keywords}` : it.text));
  const n = docs.length;
  const avg = n === 0 ? 0 : docs.reduce((s, d) => s + d.length, 0) / n;
  const df = new Map<string, number>();
  const tfs = docs.map((d) => {
    const tf = new Map<string, number>();
    for (const w of d) tf.set(w, (tf.get(w) ?? 0) + 1);
    for (const t of terms) if (tf.has(t)) df.set(t, (df.get(t) ?? 0) + 1);
    return tf;
  });
  const scored: (Ranked<T> & { i: number })[] = [];
  items.forEach((item, i) => {
    let s = 0;
    let matched = 0;
    const len = docs[i].length;
    terms.forEach((t, ti) => {
      const f = tfs[i].get(t);
      if (!f) return;
      const w = weight(ti);
      matched += w;
      const d = df.get(t) ?? 0;
      const idf = Math.log(1 + (n - d + 0.5) / (d + 0.5));
      s += (w * idf * f * (K1 + 1)) / (f + K1 * (1 - B + (B * len) / (avg || 1)));
    });
    // Coverage: a passage that matches every word of the question beats a short one that matches a single word.
    // With no secondary query every weight is 1, so this is exactly matched terms / query terms, as before.
    if (terms.length > 0) s *= matched / totalWeight;
    s *= item.boost ?? 1;
    if (item.pinned || s > 0) scored.push({ item, score: s, i });
  });
  scored.sort((a, b) => Number(!!b.item.pinned) - Number(!!a.item.pinned) || b.score - a.score || a.i - b.i);
  return scored.map(({ item, score }) => ({ item, score }));
}
