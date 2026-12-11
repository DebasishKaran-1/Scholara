import type { Embedder, VectorStore } from "./types";

/**
 * Semantic ranking over candidate passages (M5). The index is a cache: vectors are content-addressed (project, embedder and text),
 * so a passage is embedded once and reused, and a changed passage simply gets a new id. Nothing here is a source of truth.
 *
 * Isolation: every id carries the project id, the store filters by project, and the result is restricted to the candidates the
 * caller passed in, which the caller has already bounded to the active project.
 */

export interface SemanticItem {
  /** Caller's key for the passage; returned unchanged in the result. */
  key: string;
  text: string;
}

export interface SemanticHit {
  key: string;
  score: number;
}

export interface SemanticRanker {
  /** Candidates most similar to the query, best first, those below the similarity floor left out. Undefined when the ranker cannot run. */
  rank(query: string, items: readonly SemanticItem[], projectId: string): Promise<SemanticHit[] | undefined>;
}

export interface SemanticOptions {
  /** Cosine similarity below this is treated as unrelated. Calibrated on the evaluation set (tests/rag-eval.test.ts). */
  minScore?: number;
  limit?: number;
  /** Texts embedded per call. */
  batch?: number;
  /** Stop embedding new passages after this many in one query (the rest are left out of the semantic list, not an error). */
  maxNewPerQuery?: number;
}

export const DEFAULT_MIN_SCORE = 0.33;
export const DEFAULT_LIMIT = 30;

/** 53-bit string hash (cyrb53); with the length it is ample for a cache key. */
function hash(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}.${text.length.toString(36)}`;
}

export const chunkId = (projectId: string, embedderId: string, text: string): string => `${projectId}|${embedderId}|${hash(text)}`;

export function createSemanticRanker(embedder: Embedder, store: VectorStore, opts: SemanticOptions = {}): SemanticRanker {
  const minScore = opts.minScore ?? DEFAULT_MIN_SCORE;
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const batch = opts.batch ?? 32;
  const maxNew = opts.maxNewPerQuery ?? 4000;
  return {
    async rank(query, items, projectId) {
      if (!query.trim() || items.length === 0) return [];
      try {
        const ids = items.map((it) => chunkId(projectId, embedder.id, it.text));
        const missing: number[] = [];
        for (let i = 0; i < items.length && missing.length < maxNew; i++) if (!(await store.has(ids[i]))) missing.push(i);
        for (let s = 0; s < missing.length; s += batch) {
          const part = missing.slice(s, s + batch);
          const vectors = await embedder.embed(part.map((i) => items[i].text));
          await store.upsert(part.map((i, j) => ({ id: ids[i], projectId, vector: vectors[j] })));
        }
        const [qv] = await embedder.embed([query]);
        const keyOf = new Map(ids.map((id, i) => [id, items[i].key]));
        const hits = await store.query(qv, Number.MAX_SAFE_INTEGER, projectId);
        const out: SemanticHit[] = [];
        for (const h of hits) {
          const key = keyOf.get(h.id);
          if (key !== undefined && h.score >= minScore) out.push({ key, score: h.score });
          if (out.length >= limit) break;
        }
        return out;
      } catch {
        return undefined; // the embedder or store failed: the caller falls back to keyword ranking
      }
    },
  };
}
