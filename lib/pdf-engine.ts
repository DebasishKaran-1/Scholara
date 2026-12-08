import type { PdfRejection } from "./pdf-files";

/**
 * Thin layer over pdf.js. It takes the pdf.js module as an argument, so the browser (which loads it lazily with a worker)
 * and the tests (which load the Node build) share this code. Nothing here touches the DOM, storage or React.
 */

export interface TextItemLike {
  str?: string;
  hasEOL?: boolean;
}
export interface PdfPageLike {
  getTextContent(): Promise<{ items: readonly TextItemLike[] }>;
  cleanup?(): void | boolean;
}
export interface PdfDocLike {
  numPages: number;
  getPage(n: number): Promise<PdfPageLike>;
  getMetadata?(): Promise<{ info?: Record<string, unknown> }>;
}
export interface PdfLoadingTaskLike {
  promise: Promise<PdfDocLike>;
  destroy(): Promise<void>;
}
/** The one function of pdf.js this layer needs. */
export interface PdfJsLike {
  getDocument(src: { data: Uint8Array } & Record<string, unknown>): PdfLoadingTaskLike;
}

/** Options for every load. Fonts are served by the app; eval is off because nothing here needs it. */
export type LoadOptions = Record<string, unknown>;

/** pdf.js hands the bytes to its worker and detaches them, so every load gets its own copy. */
const load = (pdfjs: PdfJsLike, bytes: Uint8Array, options: LoadOptions) => pdfjs.getDocument({ ...options, data: bytes.slice(), isEvalSupported: false });

/** Maps a pdf.js error to a rejection. Matched by name, because the browser and Node builds are different modules. */
export function classifyPdfError(err: unknown): Extract<PdfRejection, "password" | "invalid"> {
  const name = typeof err === "object" && err !== null && "name" in err ? String((err as { name: unknown }).name) : "";
  if (name === "PasswordException") return "password";
  return "invalid";
}

export type InspectResult = { ok: true; pageCount: number; title?: string } | { ok: false; reason: Extract<PdfRejection, "password" | "invalid" | "no-pages"> };

/** Opens the file once to learn its page count. A file pdf.js cannot open, or that needs a password, is refused here. */
export async function inspectPdf(pdfjs: PdfJsLike, bytes: Uint8Array, options: LoadOptions = {}): Promise<InspectResult> {
  const task = load(pdfjs, bytes, options);
  try {
    const doc = await task.promise;
    if (!(doc.numPages >= 1)) return { ok: false, reason: "no-pages" };
    let title: string | undefined;
    try {
      const meta = await doc.getMetadata?.();
      const t = meta?.info?.Title;
      if (typeof t === "string" && t.trim()) title = t.trim().slice(0, 300);
    } catch { /* metadata is optional */ }
    return { ok: true, pageCount: doc.numPages, title };
  } catch (err) {
    return { ok: false, reason: classifyPdfError(err) };
  } finally {
    await task.destroy().catch(() => {});
  }
}

/** Joins the text pieces of one page: line ends become newlines, runs of spaces collapse, edges are trimmed. */
export function textFromItems(items: readonly TextItemLike[]): string {
  let out = "";
  for (const it of items) {
    if (typeof it.str !== "string") continue; // marked-content markers carry no text
    out += it.str;
    if (it.hasEOL) out += "\n";
  }
  return out
    .replace(/ /g, " ")
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface ExtractResult {
  /** One entry per page, index 0 = page 1. A page that could not be read is "" and is listed in `failedPages`. */
  pages: string[];
  failedPages: number[];
}

/**
 * Reads the text of every page, in order, keeping page boundaries. Each page is awaited in turn (pdf.js works in its own
 * worker), so the interface stays responsive. Throws if the file cannot be opened at all.
 */
export async function extractPages(
  pdfjs: PdfJsLike,
  bytes: Uint8Array,
  opts: { options?: LoadOptions; onProgress?: (done: number, total: number) => void; isCancelled?: () => boolean } = {},
): Promise<ExtractResult> {
  const task = load(pdfjs, bytes, opts.options ?? {});
  try {
    const doc = await task.promise;
    const pages: string[] = [];
    const failedPages: number[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      if (opts.isCancelled?.()) throw new Error("cancelled");
      try {
        const page = await doc.getPage(n);
        pages.push(textFromItems((await page.getTextContent()).items));
        page.cleanup?.();
      } catch {
        pages.push("");
        failedPages.push(n);
      }
      opts.onProgress?.(n, doc.numPages);
    }
    return { pages, failedPages };
  } finally {
    await task.destroy().catch(() => {});
  }
}
