/**
 * Retrieval architecture (M5). Everything here is provider- and storage-neutral: the AI engine depends only on these
 * interfaces, so replacing the in-memory store with IndexedDB or PostgreSQL (pgvector) later does not touch it.
 */

/** A retrievable unit with its provenance. `id` is stable for the same source text, so a stored vector can be reused. */
export interface Chunk {
  id: string;
  text: string;
  /** Provenance, copied from the passage: source, evidence record, PDF file and page. Never invented. */
  sourceId?: string;
  evidenceId?: string;
  fileId?: string;
  page?: number;
  /** The project this chunk belongs to. A query is always filtered to one project. */
  projectId: string;
}

/** Turns text into vectors. Local and deterministic implementations only; a hosted one needs separate approval. */
export interface Embedder {
  /** Identifies model and settings. A vector is only comparable with vectors of the same id. */
  readonly id: string;
  readonly dim: number;
  embed(texts: readonly string[]): Promise<Float32Array[]>;
}

export interface VectorHit {
  id: string;
  score: number;
}

export interface VectorStore {
  /** Replaces the vector of each id. */
  upsert(items: readonly { id: string; projectId: string; vector: Float32Array }[]): Promise<void>;
  /** Top `k` by cosine similarity among the vectors of `projectId` only. */
  query(vector: Float32Array, k: number, projectId: string): Promise<VectorHit[]>;
  remove(ids: readonly string[]): Promise<void>;
  /** Removes every vector of a project (for example when it is deleted). */
  clearProject(projectId: string): Promise<void>;
  has(id: string): Promise<boolean>;
  size(): Promise<number>;
}
