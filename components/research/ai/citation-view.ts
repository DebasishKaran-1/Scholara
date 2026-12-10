import { citationDisplayState, type CitationDisplayState, type LiveLibrary } from "../../../lib/ai/citations";
import type { PassageKind, PassageRef } from "../../../lib/ai/types";

/** Display helpers shared by the answer and the context report (M4-B). */

export interface ChatNav {
  openPdf: (fileId: string, page: number, quote?: string) => void;
  openEvidence: (id: string) => void;
  openSource: (id: string, state: "active" | "deleted") => void;
  /** Scrolls to the paragraph in the open document. False when it is not open or the text is no longer there. */
  findInDocument: (documentId: string, quote: string) => boolean;
}

export interface ChatLibrary extends LiveLibrary {
  documentExists: (id: string) => boolean;
}

export const KIND_LABEL: Record<PassageKind, string> = {
  pdf: "PDF page",
  evidence: "Evidence",
  source: "Source details",
  draft: "Your draft",
  note: "Your note",
  selection: "Your selection",
};

/** The live state of a cited or sent record. Re-checked each render; a citation is never redirected. */
export function refState(ref: PassageRef, lib: ChatLibrary): ChatRefState {
  if (ref.evidenceId === undefined && ref.sourceId === undefined && ref.fileId === undefined && ref.documentId !== undefined) return lib.documentExists(ref.documentId) ? "ok" : "missing";
  const base = citationDisplayState(ref, lib);
  // M4-C: the PDF still exists but is now shorter than the cited page (the file was replaced).
  if (base === "ok" && ref.fileId !== undefined && ref.page !== undefined && lib.filesReady) {
    const f = lib.files.find((x) => x.id === ref.fileId);
    if (f && ref.page > f.pageCount) return "page-out-of-range";
  }
  return base;
}

export type ChatRefState = CitationDisplayState | "page-out-of-range";

export const STATE_NOTE: Record<ChatRefState, string> = {
  "page-out-of-range": "page no longer in the PDF",
  ok: "",
  deleted: "source deleted",
  missing: "no longer exists",
  "pdf-removed": "PDF removed",
};

/**
 * Opens the record a passage points to: the PDF page, the evidence record, the source, or the paragraph in the draft.
 * Returns false when there is nothing to open (the caller then shows the stored snapshot).
 */
export function openRef(kind: PassageKind, ref: PassageRef, quote: string, lib: ChatLibrary, nav: ChatNav): boolean {
  const state = refState(ref, lib);
  if (state === "missing") return false;
  if (kind === "pdf" && ref.fileId && ref.page && state === "ok") {
    nav.openPdf(ref.fileId, ref.page, quote || undefined);
    return true;
  }
  if ((kind === "evidence" || kind === "note") && ref.evidenceId && state !== "deleted") {
    nav.openEvidence(ref.evidenceId);
    return true;
  }
  if (ref.sourceId && (kind === "source" || kind === "pdf" || state === "deleted")) {
    nav.openSource(ref.sourceId, state === "deleted" ? "deleted" : "active");
    return true;
  }
  if ((kind === "draft" || kind === "selection") && ref.documentId) return nav.findInDocument(ref.documentId, quote);
  return false;
}
