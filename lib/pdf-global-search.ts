import { foldText, searchPagesWindow } from "./pdf-search";
import type { PdfFile, PdfId, Source, SourceId } from "./types";

/**
 * Search across the extracted text of every imported PDF. Pure: the page text is read through an injected function and
 * nothing is stored, so the library's text is never copied anywhere (memory holds one file's pages at a time).
 *
 * It is a plain scan, no index. `LibrarySearcher` is the seam: an indexed implementation can replace createScanSearcher
 * later without the interface, the hook or the tests of the result shape changing.
 *
 * Every match in a file is counted, so totals are exact; snippets are built only for the matches that will be shown.
 * The searcher remembers, in memory and for the current query only, each file's total and the snippets it built, keyed by
 * the file's extraction state. A repeat search (a live update, "show more") therefore reads only files whose text changed
 * or that need more snippets than were built. No page text is kept, and nothing is stored.
 */

export const MIN_QUERY = 2;
export const MAX_HITS = 200;
export const MAX_HITS_PER_FILE = 20;
/** The main thread is handed back at least this often while scanning. */
const SLICE_MS = 12;

export type SourceState = "active" | "deleted" | "missing";
export type SkipReason = "pending" | "failed" | "no-text" | "unreadable";

export const SKIP_LABELS: Record<SkipReason, string> = {
  pending: "text is still being read",
  failed: "its text could not be read",
  "no-text": "scanned, no selectable text",
  unreadable: "stored text is missing or damaged",
};

export interface GlobalHit {
  fileId: PdfId;
  /** 1-based page of the file. */
  page: number;
  /** Which match this is on its page (0-based), the same numbering the reader uses. */
  index: number;
  snippet: string;
  matchStart: number;
  matchEnd: number;
}

export interface FileResult {
  fileId: PdfId;
  filename: string;
  sourceId: SourceId;
  sourceTitle: string;
  sourceState: SourceState;
  hits: GlobalHit[];
  /** Matches found in the file. Exact (more than hits.length when the per-file limit applied). */
  total: number;
  /** Kept for compatibility. Always false now that every match is counted. */
  totalIsLowerBound: boolean;
}

export interface SkippedFile {
  fileId: PdfId;
  filename: string;
  reason: SkipReason;
}

export interface LibrarySearch {
  query: string;
  results: FileResult[];
  skipped: SkippedFile[];
  /** Files whose text was actually searched. */
  searched: number;
  hitCount: number;
  /** The overall limit was reached, so later files were not searched. */
  truncated: boolean;
  /** In-scope files that were not searched because the overall limit was reached. */
  unsearched: number;
}

export interface SearchRequest {
  query: string;
  files: readonly PdfFile[];
  sources: readonly Pick<Source, "id" | "title" | "deletedAt">[];
  /** Deleted sources' PDFs, and PDFs with no source record, are searched only when this is true. Never restores anything. */
  includeDeleted: boolean;
  /** Only this source's PDFs. */
  sourceId?: SourceId;
  signal?: { aborted: boolean };
  onProgress?: (done: number, total: number) => void;
  maxHits?: number;
  maxPerFile?: number;
  /** Per-file limits that replace maxPerFile for those files ("show more in this file"). */
  perFile?: Readonly<Record<PdfId, number>>;
}

export interface LibrarySearcher {
  /** Resolves null when the search was cancelled, so a stale result can never be shown. */
  search(req: SearchRequest): Promise<LibrarySearch | null>;
  /**
   * Drops anything remembered from earlier searches, so the next search reads every file's stored text again. Called for
   * an explicit search (opening the search, pressing Enter); live updates keep reusing what is unchanged.
   */
  forget?(): void;
}

export const sourceStateOf = (file: Pick<PdfFile, "sourceId">, sources: readonly Pick<Source, "id" | "deletedAt">[]): SourceState => {
  const s = sources.find((x) => x.id === file.sourceId);
  return !s ? "missing" : s.deletedAt !== undefined ? "deleted" : "active";
};

const isPages = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

const defaultYield = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

export interface ScanOptions {
  /** Hands the main thread back. Injected so tests can count slices. */
  yieldToUi?: () => Promise<void>;
  now?: () => number;
}

interface CachedFile {
  /** The file's extraction state when it was read. Any change means the text may have changed. */
  stamp: string;
  total: number;
  /** The first matches, in order. hits.length may be less than total. */
  hits: GlobalHit[];
}

const stampOf = (f: PdfFile) => `${f.extraction.status}:${f.extraction.updatedAt}`;

export function createScanSearcher(readPages: (id: PdfId) => Promise<string[] | undefined>, opts: ScanOptions = {}): LibrarySearcher {
  const yieldToUi = opts.yieldToUi ?? defaultYield;
  const now = opts.now ?? (() => performance.now());
  // Results per file for one query. Cleared when the query changes; entries for files that are gone are dropped.
  let cacheQuery = "";
  let cache = new Map<PdfId, CachedFile>();
  return {
    forget() {
      cache = new Map();
    },
    async search(req) {
      const query = req.query.trim();
      const empty = (): LibrarySearch => ({ query, results: [], skipped: [], searched: 0, hitCount: 0, truncated: false, unsearched: 0 });
      if (query.length < MIN_QUERY) return empty();
      const maxHits = req.maxHits ?? MAX_HITS;
      const maxPerFile = req.maxPerFile ?? MAX_HITS_PER_FILE;
      const title = new Map(req.sources.map((s) => [s.id, s.title]));
      const needle = foldText(query).trim();
      if (needle !== cacheQuery) {
        cacheQuery = needle;
        cache = new Map();
      }
      const present = new Set(req.files.map((f) => f.id));
      for (const id of cache.keys()) if (!present.has(id)) cache.delete(id);

      // In scope, in a fixed order (source title, then filename), so a truncated search is the same every time.
      const inScope = req.files
        .map((file) => ({ file, state: sourceStateOf(file, req.sources) }))
        .filter(({ file, state }) => (req.sourceId ? file.sourceId === req.sourceId : true) && (state === "active" || req.includeDeleted))
        .sort((a, b) => (title.get(a.file.sourceId) ?? "").localeCompare(title.get(b.file.sourceId) ?? "") || a.file.filename.localeCompare(b.file.filename));

      const out = empty();
      let sliceStart = now();
      let done = 0;
      for (let at = 0; at < inScope.length; at++) {
        const { file, state } = inScope[at];
        if (req.signal?.aborted) return null;
        req.onProgress?.(done, inScope.length);
        const status = file.extraction.status;
        if (status !== "done") {
          out.skipped.push({ fileId: file.id, filename: file.filename, reason: status === "extracting" || status === "pending" ? "pending" : status === "no-text" ? "no-text" : "failed" });
          done++;
          continue;
        }
        const need = Math.min(req.perFile?.[file.id] ?? maxPerFile, maxHits - out.hitCount);
        let found = cache.get(file.id);
        if (!found || found.stamp !== stampOf(file) || (found.hits.length < need && found.hits.length < found.total)) {
          let pages: unknown;
          try {
            pages = await readPages(file.id);
          } catch {
            pages = undefined;
          }
          if (req.signal?.aborted) return null;
          if (!isPages(pages)) {
            cache.delete(file.id);
            out.skipped.push({ fileId: file.id, filename: file.filename, reason: "unreadable" }); // missing, removed meanwhile, or damaged
            done++;
            continue;
          }
          const w = searchPagesWindow(pages, query, need);
          found = { stamp: stampOf(file), total: w.total, hits: w.matches.map((m) => ({ fileId: file.id, page: m.page, index: m.index, snippet: m.snippet, matchStart: m.matchStart, matchEnd: m.matchEnd })) };
          cache.set(file.id, found);
          if (now() - sliceStart >= SLICE_MS) {
            await yieldToUi();
            sliceStart = now();
            if (req.signal?.aborted) return null;
          }
        }
        out.searched++;
        if (found.total > 0) {
          const take = found.hits.slice(0, need);
          out.results.push({
            fileId: file.id,
            filename: file.filename,
            sourceId: file.sourceId,
            sourceTitle: title.get(file.sourceId) ?? "",
            sourceState: state,
            hits: take,
            total: found.total,
            totalIsLowerBound: false,
          });
          out.hitCount += take.length;
          if (out.hitCount >= maxHits) {
            // The overall limit is reached. Later files are not searched, and the result says so.
            out.unsearched = inScope.length - 1 - at;
            out.truncated = out.unsearched > 0 || take.length < Math.min(found.total, req.perFile?.[file.id] ?? maxPerFile);
            break;
          }
        }
        done++;
      }
      req.onProgress?.(inScope.length, inScope.length);
      return out;
    },
  };
}
