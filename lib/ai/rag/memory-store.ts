import type { VectorHit, VectorStore } from "./types";

const norm = (v: Float32Array): number => Math.sqrt(v.reduce((s, x) => s + x * x, 0));

/** In-memory VectorStore (exact cosine search). The reference implementation and the one used by tests. */
export function createMemoryVectorStore(): VectorStore {
  const items = new Map<string, { projectId: string; vector: Float32Array; norm: number }>();
  return {
    async upsert(list) {
      for (const it of list) items.set(it.id, { projectId: it.projectId, vector: it.vector, norm: norm(it.vector) });
    },
    async query(vector, k, projectId) {
      const qn = norm(vector);
      if (qn === 0) return [];
      const hits: VectorHit[] = [];
      for (const [id, it] of items) {
        if (it.projectId !== projectId || it.norm === 0 || it.vector.length !== vector.length) continue;
        let dot = 0;
        for (let i = 0; i < vector.length; i++) dot += vector[i] * it.vector[i];
        hits.push({ id, score: dot / (qn * it.norm) });
      }
      return hits.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1)).slice(0, k);
    },
    async remove(ids) {
      for (const id of ids) items.delete(id);
    },
    async clearProject(projectId) {
      for (const [id, it] of items) if (it.projectId === projectId) items.delete(id);
    },
    async has(id) {
      return items.has(id);
    },
    async size() {
      return items.size;
    },
  };
}
