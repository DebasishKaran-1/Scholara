"use client";
import { useSyncExternalStore } from "react";
import { createIndexedDbVectorStore } from "@/lib/ai/rag/idb-store";
import { createSemanticRanker, type SemanticRanker } from "@/lib/ai/rag/semantic";
import { createTransformersEmbedder, type EmbedderProgress } from "@/lib/ai/rag/transformers-embedder";

/**
 * Opt-in semantic search state for this browser (M5). Off by default. Switching it on downloads the embedding model once and
 * keeps the choice under its own localStorage key ("scholara:v1", the library payload, is never touched). Until the model is
 * ready, and whenever it fails, every ranking falls back to the keyword ranking of M4.
 */

export const SEMANTIC_KEY = "scholara:semantic";

let progress: EmbedderProgress = { status: "idle" };
let ranker: SemanticRanker | undefined;
let started = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const set = (p: EmbedderProgress) => {
  progress = p;
  emit();
};

const embedder = createTransformersEmbedder((p) => set(p));

const readFlag = (): boolean => {
  try {
    return window.localStorage.getItem(SEMANTIC_KEY) === "1";
  } catch {
    return false;
  }
};

function start() {
  if (started || typeof window === "undefined" || typeof indexedDB === "undefined") return;
  started = true;
  ranker = createSemanticRanker(embedder, createIndexedDbVectorStore());
  void embedder.load().catch(() => {});
}

/** The ranker to use right now: only when switched on and the model is ready. */
export function getSemanticRanker(): SemanticRanker | undefined {
  if (typeof window === "undefined") return undefined;
  if (!readFlag()) return undefined;
  start();
  return progress.status === "ready" ? ranker : undefined;
}

export function setSemanticEnabled(on: boolean): void {
  try {
    if (on) window.localStorage.setItem(SEMANTIC_KEY, "1");
    else window.localStorage.removeItem(SEMANTIC_KEY);
  } catch {
    /* storage unavailable: the choice lasts until reload */
  }
  if (on) start();
  emit();
}

export interface SemanticView {
  enabled: boolean;
  progress: EmbedderProgress;
}

let cached: SemanticView = { enabled: false, progress };
const snapshot = (): SemanticView => {
  const enabled = typeof window !== "undefined" && readFlag();
  if (cached.enabled !== enabled || cached.progress !== progress) cached = { enabled, progress };
  return cached;
};
const server: SemanticView = { enabled: false, progress: { status: "idle" } };

export function useSemanticState(): SemanticView {
  const v = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    snapshot,
    () => server,
  );
  return v;
}
