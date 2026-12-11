/** Retrieval metrics for a labelled query set. Pure. A retriever returns passage ids, best first. */

export interface EvalQuery {
  q: string;
  /** Ids of the passages that answer the query (any of them counts). */
  expect: readonly string[];
  kind: string;
}

export interface EvalReport {
  n: number;
  recallAt1: number;
  recallAt3: number;
  recallAt5: number;
  /** Mean reciprocal rank, cut at rank 10. */
  mrr: number;
  /** The same figures per query kind. */
  byKind: Record<string, { n: number; recallAt3: number; mrr: number }>;
  misses: { q: string; got: string[] }[];
}

export async function evaluateRetrieval(queries: readonly EvalQuery[], retrieve: (q: string) => Promise<string[]>): Promise<EvalReport> {
  let r1 = 0, r3 = 0, r5 = 0, rr = 0;
  const byKind: EvalReport["byKind"] = {};
  const misses: EvalReport["misses"] = [];
  for (const query of queries) {
    const got = await retrieve(query.q);
    const rank = got.findIndex((id) => query.expect.includes(id));
    const hit = (k: number) => rank >= 0 && rank < k;
    if (hit(1)) r1++;
    if (hit(3)) r3++;
    else misses.push({ q: query.q, got: got.slice(0, 3) });
    if (hit(5)) r5++;
    const recip = rank >= 0 && rank < 10 ? 1 / (rank + 1) : 0;
    rr += recip;
    const b = (byKind[query.kind] ??= { n: 0, recallAt3: 0, mrr: 0 });
    b.n++;
    if (hit(3)) b.recallAt3++;
    b.mrr += recip;
  }
  const n = queries.length || 1;
  for (const b of Object.values(byKind)) {
    b.recallAt3 /= b.n;
    b.mrr /= b.n;
  }
  return { n: queries.length, recallAt1: r1 / n, recallAt3: r3 / n, recallAt5: r5 / n, mrr: rr / n, byKind, misses };
}
