import type { ExtractionStatus, PdfFile, PdfId, Source, SourceId } from "./types";

/**
 * Rules about PDF files that need no browser and no PDF engine: what may be imported, what counts as a
 * duplicate, what "no text" means. Pure, so it is tested without a DOM.
 */

/** 50 MB. A paper is usually 0.2 to 5 MB; the cap keeps one file from filling the browser's storage. */
export const MAX_PDF_BYTES = 50 * 1024 * 1024;
export const MAX_PDF_LABEL = "50 MB";

export type PdfRejection =
  | "not-pdf" // wrong extension or type
  | "empty"
  | "too-large"
  | "bad-header" // looks like a PDF by name but the bytes do not
  | "password"
  | "invalid" // the PDF engine could not read the structure
  | "no-pages"
  | "duplicate"
  | "storage";

export const REJECTION_MESSAGES: Record<Exclude<PdfRejection, "duplicate">, string> = {
  "not-pdf": "That is not a PDF. Choose a file ending in .pdf.",
  empty: "That file is empty.",
  "too-large": `That file is larger than the ${MAX_PDF_LABEL} limit.`,
  "bad-header": "That file is named like a PDF but its contents are not a PDF.",
  password: "That PDF is password-protected. Remove the password and import it again.",
  invalid: "That PDF is damaged or not readable, so it was not imported.",
  "no-pages": "That PDF has no pages, so it was not imported.",
  storage: "The PDF could not be saved in this browser. Storage may be full or unavailable.",
};

export const formatBytes = (n: number): string =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`;

/** A PDF starts with "%PDF-" within its first 1024 bytes (the spec allows leading junk). */
export function hasPdfHeader(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 1024);
  const needle = [0x25, 0x50, 0x44, 0x46, 0x2d];
  outer: for (let i = 0; i + needle.length <= head.length; i++) {
    for (let j = 0; j < needle.length; j++) if (head[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

export interface FileFacts {
  name: string;
  size: number;
  /** The browser's guess; may be empty. */
  type: string;
}

/** Checks that need only the file's name, size and type. Returns null when the file may be read further. */
export function checkFileFacts(f: FileFacts): Exclude<PdfRejection, "duplicate" | "password" | "invalid" | "no-pages" | "storage" | "bad-header"> | null {
  const named = /\.pdf$/i.test(f.name.trim());
  const typed = f.type === "application/pdf";
  if (!named && !typed) return "not-pdf";
  if (f.type && !typed && f.type !== "application/octet-stream" && f.type !== "application/x-pdf") return "not-pdf";
  if (f.size === 0) return "empty";
  if (f.size > MAX_PDF_BYTES) return "too-large";
  return null;
}

/** "Some_Great-Paper.pdf" becomes "Some Great Paper". Used as a starting title only; the user can change it. */
export const titleFromFilename = (name: string): string => name.replace(/\.pdf$/i, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();

/* ---------- extraction ---------- */

/** A page counts as having text when it holds at least this many letters or digits (a lone page number does not). */
export const MIN_PAGE_CHARS = 10;
/** Across the whole file at least this much text is needed, and on at least 10% of the pages. */
export const MIN_TOTAL_CHARS = 40;

const alnum = (s: string): number => (s.match(/[\p{L}\p{N}]/gu) ?? []).length;

export interface TextSummary {
  pagesWithText: number;
  /** "done" when the file has real, selectable text; "no-text" when it does not (a scan, or blank pages). */
  status: "done" | "no-text";
}

/** Decides, from the text of each page, whether a file is text-based. Never invents text. */
export function summariseText(pages: readonly string[]): TextSummary {
  const counts = pages.map(alnum);
  const pagesWithText = counts.filter((c) => c >= MIN_PAGE_CHARS).length;
  const total = counts.reduce((a, b) => a + b, 0);
  const enough = total >= MIN_TOTAL_CHARS && pagesWithText >= Math.max(1, Math.ceil(pages.length * 0.1));
  return { pagesWithText, status: enough ? "done" : "no-text" };
}

export const EXTRACTION_LABELS: Record<ExtractionStatus, string> = {
  pending: "Text not read yet",
  extracting: "Reading text…",
  done: "Text ready",
  "no-text": "No selectable text (scanned PDF, OCR needed)",
  failed: "Text could not be read",
};

/* ---------- relationships ---------- */

export const pdfsForSource = (files: readonly PdfFile[], sourceId: SourceId): PdfFile[] =>
  files.filter((f) => f.sourceId === sourceId).sort((a, b) => a.importedAt - b.importedAt || (a.id < b.id ? -1 : 1));

export const findPdfByHash = (files: readonly PdfFile[], hash: string): PdfFile | undefined => files.find((f) => f.hash === hash);

export type PdfRefState = "ok" | "removed" | "unknown";

/**
 * What an evidence record's PDF reference points at. "unknown" means the PDF library has not loaded (or cannot be
 * opened), which must not be reported as "removed". A removed file is never replaced by another one.
 */
export function pdfRefState(ref: { fileId: PdfId } | undefined, files: readonly PdfFile[], libraryReady: boolean): PdfRefState | "none" {
  if (!ref) return "none";
  if (files.some((f) => f.id === ref.fileId)) return "ok";
  return libraryReady ? "removed" : "unknown";
}

/** A source with its PDFs, for display. */
export const hasPdf = (files: readonly PdfFile[], source: Pick<Source, "id">): boolean => files.some((f) => f.sourceId === source.id);

/** Writes a status change into a file record. */
export const withExtraction = (f: PdfFile, status: ExtractionStatus, now: number, extra: { pagesWithText?: number; error?: string } = {}): PdfFile => ({
  ...f,
  extraction: { status, updatedAt: now, ...(extra.pagesWithText !== undefined ? { pagesWithText: extra.pagesWithText } : {}), ...(extra.error ? { error: extra.error } : {}) },
});
