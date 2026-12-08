import type { LoadOptions, PdfJsLike } from "./pdf-engine";

/**
 * Loads pdf.js in the browser, once, and only when a PDF is first needed (it is a large library; the editor never pays for it).
 * The worker and the standard fonts are served from public/pdfjs (see scripts/sync-pdfjs-assets.mjs).
 */
// The legacy build: the modern one calls Map.prototype.getOrInsertComputed, which current Chrome and Safari do not have yet.
export type PdfJsModule = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

export const PDFJS_BASE = "/pdfjs";
export const PDF_LOAD_OPTIONS: LoadOptions = { standardFontDataUrl: `${PDFJS_BASE}/standard_fonts/` };

let cached: Promise<PdfJsModule> | null = null;

export function loadPdfjs(): Promise<PdfJsModule> {
  cached ??= import("pdfjs-dist/legacy/build/pdf.mjs")
    .then((m) => {
      m.GlobalWorkerOptions.workerSrc = `${PDFJS_BASE}/pdf.worker.min.mjs`;
      return m;
    })
    .catch((err) => {
      cached = null; // a failed load (offline, blocked) can be retried
      throw err;
    });
  return cached;
}

export const asEngine = (m: PdfJsModule): PdfJsLike => m as unknown as PdfJsLike;
