import "server-only";
import { coherentClass } from "../grounding/class";
import { formatUserMessage, SYSTEM_PROMPT } from "../prompt";
import type { ContextPassage, HistoryTurn, Manifest, ManifestEntry, RetrievalNote } from "../types";

/**
 * Numbers the request's passages [P1]..[Pn] and builds the manifest that maps each marker back to its Scholara record
 * (approved decision A8). The manifest exists only for the duration of one request; markers are never reused across
 * requests, so a marker from an earlier answer means nothing here.
 */

export function buildManifest(passages: readonly ContextPassage[]): Map<string, ManifestEntry> {
  const m = new Map<string, ManifestEntry>();
  passages.forEach((p, i) => {
    const marker = `P${i + 1}`;
    m.set(marker, { marker, kind: p.kind, cls: coherentClass(p.kind, p.cls), label: p.label, text: p.text, ref: { ...p.ref } });
  });
  return m;
}

export interface PromptMessages {
  system: string;
  user: string;
}

export function buildPrompt(manifest: Manifest, history: readonly HistoryTurn[], question: string, note?: RetrievalNote): PromptMessages {
  return { system: SYSTEM_PROMPT, user: formatUserMessage([...manifest.values()], history, question, note) };
}
