import { rankPassages, type Rankable, type Ranked } from "../retrieval/rank";
import { tokenize } from "../retrieval/tokenize";
import { fuseRanks } from "./hybrid";
import type { SemanticRanker } from "./semantic";

/**
 * Hybrid ranking (M5): the keyword ranker of M4 fused with semantic similarity by weighted reciprocal rank fusion. With no
 * semantic ranker, or when it cannot run, the result is exactly the keyword ranking (so every M4 behaviour is the fallback).
 * Pinned passages (the user's selection) stay first. A passage appearing in neither list is left out, as before.
 *
 * Weights (keyword 1, semantic 3) come from tests/rag-eval.test.ts: on the evaluation set semantic similarity found paraphrased
 * evidence the keyword ranker missed, and the keyword list keeps exact words, names and numbers in the fusion.
 */

export const KEYWORD_WEIGHT = 1;
export const SEMANTIC_WEIGHT = 3;

export interface HybridOptions {
  secondaryQuery?: string;
  semantic?: SemanticRanker;
  projectId?: string;
}

/** A very short follow-up ("and its limits?") is embedded together with the previous question; a full question stands alone. */
const semanticQuery = (query: string, previous?: string): string => (previous?.trim() && tokenize(query).length < 4 ? `${previous.trim()} ${query}` : query);

export async function rankHybrid<T extends Rankable>(query: string, items: readonly T[], opts: HybridOptions = {}): Promise<Ranked<T>[]> {
  const lexical = rankPassages(query, items, opts.secondaryQuery ? { secondaryQuery: opts.secondaryQuery } : {});
  if (!opts.semantic || !opts.projectId) return lexical;
  const hits = await opts.semantic.rank(semanticQuery(query, opts.secondaryQuery), items.map((it, i) => ({ key: String(i), text: it.text })), opts.projectId);
  if (!hits) return lexical;

  const index = new Map(items.map((it, i) => [it, i] as const));
  const pinned = lexical.filter((r) => r.item.pinned);
  const lexKeys = lexical.filter((r) => !r.item.pinned).map((r) => String(index.get(r.item)));
  const denseKeys = hits.map((h) => h.key).filter((k) => !items[Number(k)].pinned);
  const k = 60;
  const fused = fuseRanks([lexKeys, denseKeys], { k, weights: [KEYWORD_WEIGHT, SEMANTIC_WEIGHT] });
  const score = (key: string) => (KEYWORD_WEIGHT / (k + lexKeys.indexOf(key) + 1)) * Number(lexKeys.includes(key)) + (SEMANTIC_WEIGHT / (k + denseKeys.indexOf(key) + 1)) * Number(denseKeys.includes(key));
  // Boost relationship signals the same way the keyword ranker does, so linked and cited sources still lead among equals.
  const ranked = fused.map((key) => ({ item: items[Number(key)], score: score(key) * (items[Number(key)].boost ?? 1) })).sort((a, b) => b.score - a.score);
  return [...pinned, ...ranked];
}
