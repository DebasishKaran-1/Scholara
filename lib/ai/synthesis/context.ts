import { type ContextReport, clampTitle, PASSAGE_SNAPSHOT_CHARS, quoteSnapshot, type StoredPassage } from "../conversation";
import { fingerprint } from "../grounding/fingerprint";
import { SYNTHESIS_PROMPT_VERSION } from "../prompt";
import type { BuiltContext, PdfLibraryState } from "../research-context";
import type { SynthesisSelection } from "./select";

/**
 * From a selection to what the turn runner needs (M4-D S5): the request body (already in `selection.body`), the stored
 * report of what was sent, and a comparison key for the pre-send check (decision D7). Pure.
 */

/** One stored passage per sent passage, with the same client-only snapshot and fingerprints as a chat report. */
export function sentPassages(sel: SynthesisSelection): StoredPassage[] {
  return sel.body.passages.map((p, i) => {
    const c = sel.candidates[i];
    return {
      marker: `P${i + 1}`,
      kind: p.kind,
      ...(p.cls ? { cls: p.cls } : {}),
      label: p.label,
      ref: { ...p.ref },
      quote: quoteSnapshot(p.text),
      passage: quoteSnapshot(p.text.length > PASSAGE_SNAPSHOT_CHARS ? p.text.slice(0, PASSAGE_SNAPSHOT_CHARS) : p.text),
      fp: fingerprint(p.text),
      ...(c?.field ? { fieldFp: fingerprint(c.field) } : {}),
      ...(c?.sourceTitle ? { sourceTitle: clampTitle(c.sourceTitle) } : {}),
      ...(c?.fileHash ? { fileHash: c.fileHash } : {}),
    };
  });
}

/** Sources that contributed at least one passage. A synthesis needs at least two (plan 4.5, S-AC22). */
export const usableSourceCount = (sel: Pick<SynthesisSelection, "sources">): number => sel.sources.filter((s) => s.included > 0).length;

export function synthesisReport(sel: SynthesisSelection, pdfLibrary: PdfLibraryState): ContextReport {
  const sent = sentPassages(sel);
  return {
    scope: "project",
    ...(sel.projectId ? { projectId: sel.projectId } : {}),
    ...(sel.documentId ? { documentId: sel.documentId } : {}),
    sent,
    omitted: sel.counts.omitted,
    anchors: 0,
    historyTurns: 0,
    selectionShortened: false,
    emptyDocument: false,
    researchMatched: sent.length > 0,
    pdfLibrary,
    estimatedInputTokens: sel.estimatedInputTokens,
    skipped: sel.skipped,
    promptVersion: SYNTHESIS_PROMPT_VERSION,
    ...(sel.body.retrieval ? { retrievalNote: sel.body.retrieval } : {}),
  };
}

/** What the turn runner builds from: nothing is sent when fewer than two selected sources have usable passages. */
export function synthesisContext(sel: SynthesisSelection, pdfLibrary: PdfLibraryState): BuiltContext {
  return { body: sel.body, report: synthesisReport(sel, pdfLibrary), nothingToSend: usableSourceCount(sel) < 2 };
}

/**
 * The comparison key for the pre-send check (decision D7, S-AC15): the exact passages, in order, and the question. Two
 * selections with the same key send the same request. Estimates and counts follow from the passages, so they are not part of it.
 */
export function selectionKey(sel: SynthesisSelection): string {
  return JSON.stringify([sel.body.question, sel.body.passages.map((p) => [p.kind, p.cls ?? "", p.label, p.text, p.ref])]);
}

/**
 * The text of the local reply when a synthesis cannot be sent (S-AC22). Counts only, never research content; it is not an AI
 * answer and nothing was sent, so no free-tier request was used.
 */
export function synthesisLocalReplyText(r: ContextReport): string {
  const n = r.retrievalNote;
  const selected = n?.sourcesSelected ?? 0;
  const lines = [`Scholara did not send this synthesis to the AI: fewer than two of the ${selected} selected source${selected === 1 ? "" : "s"} had usable passages. A synthesis needs at least two.`];
  if (n?.sourcesWithoutText) lines.push(`${n.sourcesWithoutText} selected source${n.sourcesWithoutText === 1 ? " has" : "s have"} no usable text.`);
  if (n?.sourcesOmittedForBudget) lines.push(`${n.sourcesOmittedForBudget} selected source${n.sourcesOmittedForBudget === 1 ? " did" : "s did"} not fit in the free-tier budget.`);
  if (r.skipped.pdfsNotSearched > 0) lines.push(`${r.skipped.pdfsNotSearched} PDF${r.skipped.pdfsNotSearched === 1 ? " was" : "s were"} not searched because the PDF library is ${r.pdfLibrary === "loading" ? "still loading" : "unavailable"}.`);
  lines.push("Choose other sources, or add evidence to these sources, then try again.");
  return lines.join("\n");
}
