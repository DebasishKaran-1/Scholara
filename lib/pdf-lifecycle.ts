import { formatBytes } from "./pdf-files";
import type { Evidence, PdfFile, PdfId, Source, SourceId } from "./types";

/**
 * What happens to PDFs when their source is deleted, restored or missing. Pure, so the rules are tested without a browser.
 *
 * The rules (M3-G):
 *  - Deleting a source (soft delete) keeps its PDFs and evidence exactly as they are.
 *  - Restoring a source reconnects them: files are keyed by source id, so nothing is copied or re-created.
 *  - A PDF is permanently deleted only by an explicit "Remove PDF" action on that file, after a confirmation.
 *  - Nothing is ever removed automatically: not on source deletion, not on load, not by this module.
 */

export interface PdfTotals {
  count: number;
  bytes: number;
}

export const totalsOf = (files: readonly PdfFile[]): PdfTotals => ({ count: files.length, bytes: files.reduce((n, f) => n + f.size, 0) });

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export const evidenceForSource = (evidence: readonly Evidence[], sourceId: SourceId): Evidence[] => evidence.filter((e) => e.sourceId === sourceId);
export const evidenceForPdf = (evidence: readonly Evidence[], fileId: PdfId): Evidence[] => evidence.filter((e) => e.pdf?.fileId === fileId);

/** What a source deletion leaves in place, for the confirmation text. */
export interface DeletionImpact {
  pdfs: PdfTotals;
  evidence: number;
}

export function deletionImpact(sourceId: SourceId, files: readonly PdfFile[], evidence: readonly Evidence[]): DeletionImpact {
  return { pdfs: totalsOf(files.filter((f) => f.sourceId === sourceId)), evidence: evidenceForSource(evidence, sourceId).length };
}

/** "Its 2 PDFs (1.4 MB) stay in this browser and 3 evidence records are kept." Empty when there is nothing to say. */
export function keptSentence(impact: DeletionImpact): string {
  const parts: string[] = [];
  if (impact.pdfs.count > 0) parts.push(`${plural(impact.pdfs.count, "PDF")} (${formatBytes(impact.pdfs.bytes)}) ${impact.pdfs.count === 1 ? "stays" : "stay"} in this browser`);
  if (impact.evidence > 0) parts.push(`${plural(impact.evidence, "evidence record")} ${impact.evidence === 1 ? "is" : "are"} kept`);
  if (parts.length === 0) return "";
  return `Its ${parts.join(" and ")}.`;
}

/** Files whose source id matches no source record at all (not even a deleted one). They are listed, never removed automatically. */
export function unattachedFiles(files: readonly PdfFile[], sources: readonly Pick<Source, "id">[]): PdfFile[] {
  const known = new Set(sources.map((s) => s.id));
  return files.filter((f) => !known.has(f.sourceId));
}

/** Data in the store with no file record to own it: bytes or text left behind. Reported only; removing it is an explicit action. */
export function leftoverIds(keys: { files: readonly string[]; bytes: readonly string[]; text: readonly string[] }): string[] {
  const owned = new Set(keys.files);
  return [...new Set([...keys.bytes, ...keys.text])].filter((id) => !owned.has(id));
}

/** What removing one file means, for its confirmation. */
export interface RemovalImpact {
  evidence: number;
  sourceDeleted: boolean;
}

export const removalImpact = (file: PdfFile, evidence: readonly Evidence[], sources: readonly Pick<Source, "id" | "deletedAt">[]): RemovalImpact => ({
  evidence: evidenceForPdf(evidence, file.id).length,
  sourceDeleted: sources.find((s) => s.id === file.sourceId)?.deletedAt !== undefined,
});

export function removalSentence(file: Pick<PdfFile, "filename">, impact: RemovalImpact): string {
  const kept = impact.evidence === 0 ? "any evidence" : plural(impact.evidence, "evidence record");
  return `This permanently deletes the PDF and its extracted text from this browser. It cannot be undone, but you can import the file again later. The source${impact.sourceDeleted ? " (which stays deleted)" : ""}, its citations and ${kept} are kept${impact.evidence > 0 ? `; ${impact.evidence === 1 ? "it" : "they"} will show “PDF removed”` : ""}.`;
}
