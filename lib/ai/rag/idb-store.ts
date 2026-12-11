import type { VectorHit, VectorStore } from "./types";

/**
 * VectorStore backed by IndexedDB (browser). A separate database from the PDF library ("scholara-files") and from the
 * localStorage payload, so it can never affect either: deleting it only means passages are embedded again. Exact cosine search
 * over the vectors of one project (an index on projectId); fine for the thousands of passages of a personal library.
 */

const DB = "scholara-vectors";
const STORE = "vectors";

interface Row {
  id: string;
  projectId: string;
  vector: Float32Array;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const s = req.result.createObjectStore(STORE, { keyPath: "id" });
      s.createIndex("projectId", "projectId");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const done = (tx: IDBTransaction): Promise<void> => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
const result = <T,>(r: IDBRequest<T>): Promise<T> => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export function createIndexedDbVectorStore(): VectorStore {
  let db: Promise<IDBDatabase> | null = null;
  const get = () => (db ??= open());
  return {
    async upsert(items) {
      const tx = (await get()).transaction(STORE, "readwrite");
      for (const it of items) tx.objectStore(STORE).put({ id: it.id, projectId: it.projectId, vector: it.vector } satisfies Row);
      await done(tx);
    },
    async query(vector, k, projectId) {
      const qn = Math.sqrt(vector.reduce((s, x) => s + x * x, 0));
      if (qn === 0) return [];
      const rows = await result((await get()).transaction(STORE).objectStore(STORE).index("projectId").getAll(projectId)) as Row[];
      const hits: VectorHit[] = [];
      for (const r of rows) {
        if (r.vector.length !== vector.length) continue;
        let dot = 0, n = 0;
        for (let i = 0; i < vector.length; i++) {
          dot += vector[i] * r.vector[i];
          n += r.vector[i] * r.vector[i];
        }
        if (n > 0) hits.push({ id: r.id, score: dot / (qn * Math.sqrt(n)) });
      }
      return hits.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1)).slice(0, k);
    },
    async remove(ids) {
      const tx = (await get()).transaction(STORE, "readwrite");
      for (const id of ids) tx.objectStore(STORE).delete(id);
      await done(tx);
    },
    async clearProject(projectId) {
      const tx = (await get()).transaction(STORE, "readwrite");
      const s = tx.objectStore(STORE);
      const keys = await result(s.index("projectId").getAllKeys(projectId));
      for (const k of keys) s.delete(k);
      await done(tx);
    },
    async has(id) {
      return (await result((await get()).transaction(STORE).objectStore(STORE).count(id))) > 0;
    },
    async size() {
      return result((await get()).transaction(STORE).objectStore(STORE).count());
    },
  };
}
