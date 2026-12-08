import { generateId } from "./documents";
import { extractPages, inspectPdf, type LoadOptions, type PdfJsLike } from "./pdf-engine";
import { checkFileFacts, MAX_PDF_BYTES, findPdfByHash, hasPdfHeader, REJECTION_MESSAGES, summariseText, withExtraction, type PdfRejection } from "./pdf-files";
import { PdfStoreError, type PdfStore } from "./pdf-store";
import type { PdfFile, SourceId } from "./types";

/**
 * Importing a PDF and reading its text. The steps are pure functions of their inputs (the store and the PDF engine are passed
 * in), so the same code runs in the browser and in the unit tests.
 */

export interface ImportDeps {
  store: PdfStore;
  pdfjs: PdfJsLike;
  loadOptions?: LoadOptions;
  now: number;
  /** Defaults to SHA-256 (see sha256Hex). */
  hash?: (bytes: Uint8Array) => Promise<string>;
}

export interface ImportRequest {
  name: string;
  size: number;
  type: string;
  bytes: ArrayBuffer;
  sourceId: SourceId;
}

export type ImportOutcome =
  | { ok: true; file: PdfFile }
  | { ok: false; reason: PdfRejection; message: string; /** The file that already holds these exact bytes. */ existing?: PdfFile };

const reject = (reason: Exclude<PdfRejection, "duplicate">, message: string = REJECTION_MESSAGES[reason]): ImportOutcome => ({ ok: false, reason, message });

/** SHA-256 as lower-case hex. Where the browser has no Web Crypto (an insecure page), a weaker FNV-1a checksum is used instead. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest("SHA-256", bytes.slice());
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193) >>> 0;
  return `fnv-${bytes.length}-${h.toString(16)}`;
}

/**
 * Validates and stores one file. Nothing is stored unless every check passes, and an existing file is never replaced: a
 * file with the same bytes is reported as a duplicate, a different file becomes an additional PDF of the source.
 */
export async function importPdf(deps: ImportDeps, req: ImportRequest): Promise<ImportOutcome> {
  const facts = checkFileFacts({ name: req.name, size: req.size, type: req.type });
  if (facts) return reject(facts);
  const bytes = new Uint8Array(req.bytes);
  if (bytes.length === 0) return reject("empty");
  if (bytes.length > MAX_PDF_BYTES) return reject("too-large");
  if (!hasPdfHeader(bytes)) return reject("bad-header");

  const hash = await (deps.hash ?? sha256Hex)(bytes);
  const existing = await deps.store.listFiles();
  const same = findPdfByHash(existing, hash);
  if (same) return { ok: false, reason: "duplicate", message: `This PDF is already imported as “${same.filename}”.`, existing: same };

  const inspected = await inspectPdf(deps.pdfjs, bytes, deps.loadOptions);
  if (!inspected.ok) return reject(inspected.reason);

  const file: PdfFile = {
    id: generateId("pdf", new Set(existing.map((f) => f.id))),
    sourceId: req.sourceId,
    filename: req.name.trim().slice(0, 255) || "document.pdf",
    size: bytes.length,
    hash,
    pageCount: inspected.pageCount,
    importedAt: deps.now,
    extraction: { status: "pending", updatedAt: deps.now },
  };
  try {
    await deps.store.putFile(file, req.bytes.slice(0));
  } catch (err) {
    return reject("storage", err instanceof PdfStoreError && err.kind === "quota" ? "The browser has no space left for this file. Remove a PDF you no longer need and try again." : REJECTION_MESSAGES.storage);
  }
  return { ok: true, file };
}

export interface ExtractionHooks {
  /** Called with each new state of the record (extracting, then the result). */
  onUpdate?: (file: PdfFile) => void;
  onProgress?: (done: number, total: number) => void;
  isCancelled?: () => boolean;
  now?: () => number;
}

/**
 * Reads the text of a stored file, page by page, and records the result. Never throws: a failure is recorded on the file as
 * status "failed" with a reason, so the PDF stays usable for reading. A scan is recorded as "no-text" and nothing is invented.
 */
export async function runExtraction(deps: Pick<ImportDeps, "store" | "pdfjs" | "loadOptions">, fileId: string, hooks: ExtractionHooks = {}): Promise<PdfFile | undefined> {
  const now = hooks.now ?? Date.now;
  const record = await deps.store.getFile(fileId);
  if (!record) return undefined;
  const save = async (next: PdfFile) => {
    await deps.store.updateFile(next);
    hooks.onUpdate?.(next);
    return next;
  };
  try {
    await save(withExtraction(record, "extracting", now()));
    const stored = await deps.store.getBytes(fileId);
    if (!stored) return await save(withExtraction(record, "failed", now(), { error: "The stored copy of this PDF is missing." }));
    const { pages, failedPages } = await extractPages(deps.pdfjs, new Uint8Array(stored), { options: deps.loadOptions, onProgress: hooks.onProgress, isCancelled: hooks.isCancelled });
    const summary = summariseText(pages);
    await deps.store.putPages(fileId, pages);
    const note = failedPages.length > 0 ? `The text of ${failedPages.length === 1 ? `page ${failedPages[0]}` : `${failedPages.length} pages (${failedPages.slice(0, 5).join(", ")}${failedPages.length > 5 ? "…" : ""})`} could not be read.` : undefined;
    return await save(withExtraction(record, summary.status, now(), { pagesWithText: summary.pagesWithText, error: note }));
  } catch (err) {
    const message = err instanceof Error && err.message === "cancelled" ? "Reading the text was interrupted." : "The text of this PDF could not be read.";
    try {
      return await save(withExtraction(record, "failed", now(), { error: message }));
    } catch {
      return undefined; // the store itself is failing; there is nowhere to record it
    }
  }
}

/** A file left as "extracting" by a closed tab is not running any more. It is shown as failed so it can be retried. */
export const settleInterrupted = (files: PdfFile[], now: number): PdfFile[] =>
  files.map((f) => (f.extraction.status === "extracting" ? withExtraction(f, "failed", now, { error: "Reading the text was interrupted." }) : f));
