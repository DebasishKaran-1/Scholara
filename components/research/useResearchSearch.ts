"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createScanSearcher, EMPTY_MEMORY, MAX_HITS, MAX_HITS_PER_FILE, MIN_QUERY, searchMemory, SECTION_PAGE,
  type LibrarySearch, type MemoryResults, type ResultKind,
} from "@/lib/research-search";
import type { Evidence, PdfFile, PdfId, Source } from "@/lib/types";

const DEBOUNCE_MS = 300;

export type MemoryKind = Exclude<ResultKind, "pdf">;

/** Everything about the search the user set up. Kept by the workspace (in memory only), so it survives tab switches. */
export interface ResearchSearchUi {
  open: boolean;
  /** What is typed. */
  text: string;
  /** What is searched: `text` once typing pauses, or at once on Enter. */
  committed: string;
  /** "" = every source. */
  sourceId: string;
  includeDeleted: boolean;
  filter: ResultKind | "all";
  /** PDF matches the scan may collect before it stops ("Search remaining PDFs" raises it). */
  pdfBudget: number;
  /** Matches shown per file where the user asked for more. */
  perFile: Record<PdfId, number>;
  /** Results shown per in-memory section. */
  shown: Record<MemoryKind, number>;
  /** Counts explicit searches (Enter, opening the view); each one reads the stored text again. */
  run: number;
}

const FIRST_PAGE: Pick<ResearchSearchUi, "pdfBudget" | "perFile" | "shown"> = {
  pdfBudget: MAX_HITS,
  perFile: {},
  shown: { source: SECTION_PAGE, excerpt: SECTION_PAGE, note: SECTION_PAGE },
};

const INITIAL: ResearchSearchUi = { open: false, text: "", committed: "", sourceId: "", includeDeleted: false, filter: "all", run: 0, ...FIRST_PAGE };

export interface ResearchSearchInput {
  files: PdfFile[];
  /** Every source record, deleted ones included. */
  sources: Source[];
  evidence: Evidence[];
  pdfStatus: "loading" | "ready" | "unavailable";
  readPages: (id: PdfId) => Promise<string[] | undefined>;
  /** True while the Sources panel could show the search (its tab is selected and no detail is open). Combined with `ui.open`. */
  active: boolean;
}

export interface ResearchSearch {
  ui: ResearchSearchUi;
  setOpen: (open: boolean) => void;
  setText: (text: string) => void;
  /** Searches what is typed now (Enter). */
  submit: () => void;
  setSourceId: (id: string) => void;
  setIncludeDeleted: (v: boolean) => void;
  setFilter: (f: ResultKind | "all") => void;
  showMore: (kind: MemoryKind) => void;
  /** Shows the next matches of one file. `shownNow` is how many it shows now. */
  showMoreInFile: (fileId: PdfId, shownNow: number) => void;
  /** Continues the PDF scan past the overall limit. */
  searchMorePdfs: () => void;
  /** True when the committed query is long enough to search. */
  ready: boolean;
  memory: MemoryResults;
  pdf: {
    /** The latest PDF result for the current query and scope. May be a moment out of date while `updating`. */
    result: LibrarySearch | null;
    /** A search is running and there is no result for this query and scope yet. */
    searching: boolean;
    /** A result is shown and a newer search (after a change) is running. */
    updating: boolean;
    progress: { done: number; total: number } | null;
  };
}

/**
 * State and live results of the unified research search. In-memory kinds (evidence, notes, sources) are recomputed on
 * every change of the records. The PDF scan restarts when anything that changes what it would find changes (the query,
 * the scope, the files and their text state, source titles and deletions); the searcher's per-file cache makes a restart
 * read only files whose text changed. The previous result stays on screen until the new one is ready, and a result that
 * no longer matches the current request is never presented as current.
 */
export function useResearchSearch({ files, sources, evidence, pdfStatus, readPages, active }: ResearchSearchInput): ResearchSearch {
  const [ui, setUi] = useState<ResearchSearchUi>(INITIAL);
  const [done, setDone] = useState<{ key: string; scopeKey: string; result: LibrarySearch } | null>(null);
  const [progress, setProgress] = useState<{ key: string; done: number; total: number } | null>(null);
  // readPages is stable (the library hook memoises it), so the searcher and its cache live as long as the workspace.
  const searcher = useMemo(() => createScanSearcher(readPages), [readPages]);
  const latest = useRef({ files, sources });
  useEffect(() => {
    latest.current = { files, sources };
  });

  const commit = useCallback((q: string) => setUi((u) => (u.committed === q.trim() ? u : { ...u, committed: q.trim(), ...FIRST_PAGE })), []);

  // Debounce: the query that is searched trails what was typed.
  useEffect(() => {
    if (ui.text.trim() === ui.committed) return;
    const t = setTimeout(() => commit(ui.text), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [ui.text, ui.committed, commit]);

  const ready = ui.committed.length >= MIN_QUERY;
  // Nothing is searched while the search view is closed, even if a query is kept for when it reopens.
  const on = active && ui.open;
  const scopeKey = JSON.stringify([ui.committed, ui.sourceId, ui.includeDeleted]);
  const filesKey = files.map((f) => `${f.id}:${f.sourceId}:${f.filename}:${f.extraction.status}:${f.extraction.updatedAt}`).join("|");
  const sourcesKey = sources.map((s) => `${s.id}:${s.title}:${s.deletedAt ?? ""}`).join("|");
  const key = JSON.stringify([scopeKey, ui.pdfBudget, ui.perFile, filesKey, sourcesKey, ui.run]);
  const searchable = on && ready && pdfStatus === "ready";

  useEffect(() => {
    if (!searchable) return;
    const signal = { aborted: false };
    const { files: f, sources: s } = latest.current;
    void searcher
      .search({
        query: ui.committed,
        files: f,
        sources: s,
        includeDeleted: ui.includeDeleted,
        sourceId: ui.sourceId || undefined,
        maxHits: ui.pdfBudget,
        perFile: ui.perFile,
        signal,
        onProgress: (d, total) => !signal.aborted && setProgress({ key, done: d, total }),
      })
      .then((result) => {
        if (result && !signal.aborted) setDone({ key, scopeKey, result });
      });
    return () => {
      signal.aborted = true;
    };
    // `key` covers every input read above (query, scope, budget, files, sources); listing the objects themselves would
    // restart the scan on renders that change nothing it would find.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, searchable, searcher]);

  const memory = useMemo(
    () => (on && ready ? searchMemory(evidence, { query: ui.committed, sources, includeDeleted: ui.includeDeleted, sourceId: ui.sourceId || undefined }) : EMPTY_MEMORY),
    [on, ready, evidence, sources, ui.committed, ui.includeDeleted, ui.sourceId],
  );

  const result = ready && done?.scopeKey === scopeKey ? done.result : null;
  const fresh = done?.key === key;
  const prog = progress?.key === key ? { done: progress.done, total: progress.total } : null;

  const patchScope = useCallback((patch: Partial<ResearchSearchUi>) => setUi((u) => ({ ...u, ...patch, ...FIRST_PAGE })), []);

  return {
    ui,
    // Opening the search is an explicit search: stored text is read again, so damage or removal outside the app is reported.
    setOpen: useCallback((open: boolean) => {
      if (open) searcher.forget?.();
      setUi((u) => (u.open === open ? u : { ...u, open, run: open ? u.run + 1 : u.run }));
    }, [searcher]),
    setText: useCallback((text: string) => setUi((u) => ({ ...u, text })), []),
    submit: useCallback(() => {
      searcher.forget?.();
      setUi((u) => ({ ...u, run: u.run + 1, ...(u.committed === u.text.trim() ? {} : { committed: u.text.trim(), ...FIRST_PAGE }) }));
    }, [searcher]),
    setSourceId: useCallback((sourceId: string) => patchScope({ sourceId }), [patchScope]),
    setIncludeDeleted: useCallback((includeDeleted: boolean) => patchScope({ includeDeleted }), [patchScope]),
    setFilter: useCallback((filter: ResultKind | "all") => setUi((u) => ({ ...u, filter })), []),
    showMore: useCallback((kind: MemoryKind) => setUi((u) => ({ ...u, shown: { ...u.shown, [kind]: u.shown[kind] + SECTION_PAGE } })), []),
    showMoreInFile: useCallback(
      // The overall budget grows by the same amount, so showing more of one file never pushes later files out.
      (fileId: PdfId, shownNow: number) => setUi((u) => ({ ...u, perFile: { ...u.perFile, [fileId]: shownNow + MAX_HITS_PER_FILE }, pdfBudget: u.pdfBudget + MAX_HITS_PER_FILE })),
      [],
    ),
    searchMorePdfs: useCallback(() => setUi((u) => ({ ...u, pdfBudget: u.pdfBudget + MAX_HITS })), []),
    ready,
    memory,
    pdf: { result, searching: searchable && !result, updating: searchable && !!result && !fresh, progress: prog },
  };
}
