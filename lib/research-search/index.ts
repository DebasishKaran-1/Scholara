/**
 * Unified research search: one query over
 * - extracted PDF page text (lib/pdf-global-search.ts, asynchronous, read from IndexedDB one file at a time),
 * - evidence excerpts and evidence notes, and source metadata (./memory.ts, synchronous, over records already in memory).
 *
 * Deterministic and local: plain text matching, no index, no stored copy of any text. Each part is its own module so it
 * can be tested, and replaced, on its own.
 */
export { createScanSearcher, MAX_HITS, MAX_HITS_PER_FILE, MIN_QUERY, SKIP_LABELS, sourceStateOf } from "../pdf-global-search";
export type { FileResult, GlobalHit, LibrarySearch, LibrarySearcher, SearchRequest, SourceState } from "../pdf-global-search";
export { EMPTY_MEMORY, evidenceSnippet, searchMemory, SOURCE_FIELD_LABELS, sourceFields, sourceFieldValue } from "./memory";
export type { EvidenceField, EvidenceMatch, MemoryResults, ResearchScope, SourceField, SourceMatch } from "./memory";
export type { Segment } from "./text";

export type ResultKind = "source" | "excerpt" | "note" | "pdf";

export const RESULT_KIND_LABELS: Record<ResultKind, string> = {
  source: "Sources",
  excerpt: "Evidence excerpts",
  note: "Evidence notes",
  pdf: "PDF text",
};

/** Results of the in-memory kinds shown at first, and added per "Show more". */
export const SECTION_PAGE = 20;
