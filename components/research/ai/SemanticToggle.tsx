"use client";
import { getSemanticRanker, setSemanticEnabled, useSemanticState } from "@/components/research/semantic";
import { MODEL_DOWNLOAD_MB } from "@/lib/ai/rag/transformers-embedder";
import { useEffect } from "react";

/** Switch for semantic search (M5). Off by default; says what it downloads and that nothing leaves the device. */
export default function SemanticToggle() {
  const s = useSemanticState();
  useEffect(() => {
    if (s.enabled) getSemanticRanker(); // starts loading the cached model after a reload
  }, [s.enabled]);
  const st = s.progress;
  return (
    <div data-semantic className="mb-2 border-b border-line pb-2 text-[11px] leading-relaxed text-muted">
      <label className="flex items-start gap-2">
        <input type="checkbox" data-semantic-toggle checked={s.enabled} onChange={(e) => setSemanticEnabled(e.target.checked)} className="mt-0.5 accent-[var(--color-accent)]" />
        <span>
          <span className="font-medium text-fg">Semantic search (beta)</span>: also match passages by meaning, not only by shared words.
        </span>
      </label>
      {!s.enabled && <p className="ml-6">Downloads a small language model once (about {MODEL_DOWNLOAD_MB} MB) and runs it on this device. Your questions and passages are not sent anywhere for this.</p>}
      {s.enabled && (
        <p role="status" data-semantic-status className="ml-6">
          {st.status === "loading" && `Downloading the model… ${st.percent ?? 0}%. Until it is ready, keyword search is used.`}
          {st.status === "ready" && "On. Questions are matched by words and by meaning."}
          {st.status === "error" && `The model could not be loaded (${st.message ?? "unknown error"}). Keyword search is used.`}
          {st.status === "idle" && "Starting…"}
        </p>
      )}
    </div>
  );
}
