import type { Embedder } from "./types";

/**
 * Local sentence embeddings with all-MiniLM-L6-v2 (384 dimensions, 8-bit quantised, about 23 MB), run in the browser through
 * transformers.js (ONNX runtime, WebAssembly). The library is imported only when semantic search is switched on, so it adds
 * nothing to the page otherwise. After the first download the model files are cached by the browser and everything runs on this
 * device; no passage or question is ever sent anywhere. The model and the runtime's WebAssembly files are static downloads from
 * the Hugging Face Hub and a public CDN; that is the only network use, and it is disclosed before it happens.
 */

export const MODEL_ID = "Xenova/all-MiniLM-L6-v2";
export const MODEL_DOWNLOAD_MB = 23;

export type EmbedderProgress = { status: "idle" | "loading" | "ready" | "error"; percent?: number; message?: string };

export function createTransformersEmbedder(onProgress: (p: EmbedderProgress) => void = () => {}): Embedder & { load(): Promise<void> } {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let extractor: Promise<any> | null = null;
  const load = () =>
    (extractor ??= (async () => {
      onProgress({ status: "loading", percent: 0 });
      try {
        const { pipeline, env } = await import("@huggingface/transformers");
        env.allowLocalModels = false;
        const files = new Map<string, { loaded: number; total: number }>();
        const ex = await pipeline("feature-extraction", MODEL_ID, {
          dtype: "q8",
          progress_callback: (e: { status: string; file?: string; loaded?: number; total?: number }) => {
            if (e.status === "progress" && e.file && e.total) {
              files.set(e.file, { loaded: e.loaded ?? 0, total: e.total });
              const all = [...files.values()];
              const total = all.reduce((s, f) => s + f.total, 0);
              onProgress({ status: "loading", percent: Math.round((all.reduce((s, f) => s + f.loaded, 0) / total) * 100) });
            }
          },
        });
        onProgress({ status: "ready" });
        return ex;
      } catch (e) {
        extractor = null;
        onProgress({ status: "error", message: e instanceof Error ? e.message : "The model could not be loaded." });
        throw e;
      }
    })());
  return {
    id: `${MODEL_ID}@q8`,
    dim: 384,
    load: async () => void (await load()),
    async embed(texts) {
      const ex = await load();
      const out: Float32Array[] = [];
      for (let i = 0; i < texts.length; i += 16) {
        const t = await ex(texts.slice(i, i + 16), { pooling: "mean", normalize: true });
        const rows = t.tolist() as number[][];
        for (const r of rows) out.push(Float32Array.from(r));
        await new Promise((r) => setTimeout(r, 0)); // let the page breathe between batches
      }
      return out;
    },
  };
}
