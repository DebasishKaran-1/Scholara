/**
 * Reciprocal rank fusion (Cormack et al., 2009) of several ranked id lists. Each list contributes 1 / (k + rank), so a passage
 * ranked well by both the keyword ranker and the vector search wins, and neither list's raw scores need to be comparable.
 * Deterministic: ties keep the order of the first list that contains the id. `weights` scales a list's contribution.
 */
export function fuseRanks(lists: readonly (readonly string[])[], opts: { k?: number; weights?: readonly number[] } = {}): string[] {
  const k = opts.k ?? 60;
  const score = new Map<string, number>();
  const first = new Map<string, number>();
  let order = 0;
  lists.forEach((list, li) => {
    const w = opts.weights?.[li] ?? 1;
    list.forEach((id, rank) => {
      score.set(id, (score.get(id) ?? 0) + w / (k + rank + 1));
      if (!first.has(id)) first.set(id, order++);
    });
  });
  return [...score.keys()].sort((a, b) => score.get(b)! - score.get(a)! || first.get(a)! - first.get(b)!);
}
