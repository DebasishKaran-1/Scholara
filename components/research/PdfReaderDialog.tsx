"use client";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, FileText, Maximize2, Quote, RotateCcw, Search, TriangleAlert, X, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import IconButton from "@/components/ui/IconButton";
import { EXTRACTION_LABELS, formatBytes } from "@/lib/pdf-files";
import { excerptCandidates, findInPieces, type HighlightRange, type TextPiece } from "@/lib/pdf-highlight";
import { clampPage, cleanSelection, searchPages } from "@/lib/pdf-search";
import { loadPdfjs, PDF_LOAD_OPTIONS, type PdfJsModule } from "@/lib/pdfjs-browser";
import { authorsLine } from "@/lib/sources";
import type { PdfFile, Source } from "@/lib/types";

type Doc = Awaited<ReturnType<PdfJsModule["getDocument"]>["promise"]>;

export interface PdfCapture {
  text: string;
  /** 1-based page of the file. */
  page: number;
}

interface Props {
  file: PdfFile;
  /** The file's source record, deleted or not; undefined when it no longer exists. */
  source: Source | undefined;
  initialPage: number;
  /** Text to mark on the opening page (the excerpt of the evidence that was opened). Never edits the PDF or the evidence. */
  highlight?: string;
  /** Opens with this search already applied (a hit from the library-wide search), on the match at `initialMatch`. */
  initialQuery?: string;
  initialMatch?: { page: number; index: number };
  /** Pages read so far while the text is being extracted. */
  progress?: { done: number; total: number };
  readBytes: (id: string) => Promise<ArrayBuffer | undefined>;
  readPages: (id: string) => Promise<string[] | undefined>;
  /** Said by the workspace, e.g. after evidence from this PDF was saved. */
  externalNotice?: string;
  onRetryExtraction: () => void;
  onViewSource: () => void;
  onCapture: (c: PdfCapture) => void;
  onRestoreSource: () => void;
  onClose: () => void;
}

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const MAX_FIT = 1.75;
const btn = "inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-line px-2.5 text-xs font-medium text-fg transition-colors hover:bg-elevated disabled:opacity-40 disabled:pointer-events-none";

type LoadState = { kind: "loading" } | { kind: "ready"; doc: Doc } | { kind: "error"; why: "missing" | "damaged" | "engine" };

/**
 * Full-window PDF reader over the workspace. One page is shown at a time, so a selection always belongs to exactly one
 * page and an evidence record can name it. The text layer holds the file's own text, which is what the user selects.
 */
export default function PdfReaderDialog({ file, source, initialPage, highlight, initialQuery, initialMatch, progress, readBytes, readPages, externalNotice, onRetryExtraction, onViewSource, onCapture, onRestoreSource, onClose }: Props) {
  const uid = useId();
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });
  const [page, setPage] = useState(() => clampPage(initialPage, file.pageCount));
  const [startPage] = useState(() => clampPage(initialPage, file.pageCount));
  const [pageDraft, setPageDraft] = useState<string | null>(null);
  const [notice, setNotice] = useState(initialPage > file.pageCount ? `Page ${initialPage} is not in this PDF, which has ${file.pageCount}. Showing page ${file.pageCount}.` : "");
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [scale, setScale] = useState(1);
  // What was last drawn, and for which page, zoom and width. Anything else is "rendering", so no state is set at the start of an effect.
  const [drawn, setDrawn] = useState<{ key: string; state: "ready" | "error" } | null>(null);
  const [width, setWidth] = useState(0);
  const [selection, setSelection] = useState("");
  const [query, setQuery] = useState(initialQuery ?? "");
  const [submitted, setSubmitted] = useState(initialQuery ?? "");
  // null until the user moves: then the match a library-wide search hit pointed at (or the first).
  const [picked, setPicked] = useState<number | null>(null);
  const [pages, setPages] = useState<string[] | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const hitsRef = useRef<HTMLDivElement>(null);
  const excerptNoteRef = useRef<HTMLParagraphElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  /* ----- open the file ----- */
  useEffect(() => {
    let cancelled = false;
    let task: { destroy: () => Promise<void> } | null = null;
    (async () => {
      const bytes = await readBytes(file.id).catch(() => undefined);
      if (cancelled) return;
      if (!bytes) return setLoad({ kind: "error", why: "missing" });
      let pdfjs: PdfJsModule;
      try {
        pdfjs = await loadPdfjs();
      } catch {
        if (!cancelled) setLoad({ kind: "error", why: "engine" });
        return;
      }
      try {
        const t = pdfjs.getDocument({ ...PDF_LOAD_OPTIONS, data: new Uint8Array(bytes) });
        task = t;
        const doc = await t.promise;
        if (!cancelled) setLoad({ kind: "ready", doc });
      } catch {
        if (!cancelled) setLoad({ kind: "error", why: "damaged" });
      }
    })();
    return () => {
      cancelled = true;
      void task?.destroy().catch(() => {});
    };
  }, [file.id, readBytes]);

  /* ----- extracted text, for search ----- */
  const status = file.extraction.status;
  useEffect(() => {
    let cancelled = false;
    if (status !== "done") return;
    readPages(file.id).then((p) => !cancelled && setPages(p ?? null), () => !cancelled && setPages(null));
    return () => {
      cancelled = true;
    };
  }, [file.id, status, readPages]);

  /* ----- viewport width, for fit-to-width ----- */
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [load.kind]);

  /* ----- draw the page ----- */
  const doc = load.kind === "ready" ? load.doc : null;
  const drawKey = `${page}|${zoom}|${width}`;
  const renderState: "rendering" | "ready" | "error" = drawn?.key === drawKey ? drawn.state : "rendering";
  useEffect(() => {
    if (!doc || width === 0) return;
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<unknown> } | null = null;
    (async () => {
      try {
        const pdfjs = await loadPdfjs();
        const p = await doc.getPage(page);
        if (cancelled) return;
        const base = p.getViewport({ scale: 1 });
        const effective = zoom === "fit" ? Math.min(MAX_FIT, Math.max(0.3, (width - 32) / base.width)) : zoom;
        setScale(effective);
        const viewport = p.getViewport({ scale: effective });
        const canvas = canvasRef.current, layer = textRef.current;
        if (!canvas || !layer) return;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        renderTask = p.render({ canvas, viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined });
        await renderTask.promise;
        if (cancelled) return;
        layer.replaceChildren();
        layer.style.setProperty("--total-scale-factor", String(effective));
        layer.style.width = `${Math.floor(viewport.width)}px`;
        layer.style.height = `${Math.floor(viewport.height)}px`;
        const text = new pdfjs.TextLayer({ textContentSource: p.streamTextContent(), container: layer, viewport });
        await text.render();
        if (!cancelled) setDrawn({ key: drawKey, state: "ready" });
      } catch (err) {
        const name = typeof err === "object" && err !== null && "name" in err ? String((err as { name: unknown }).name) : "";
        if (name === "RenderingCancelledException" || cancelled) return;
        console.warn(`Scholara: page ${page} of a PDF could not be drawn.`, err);
        setDrawn({ key: drawKey, state: "error" });
      }
    })();
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, page, zoom, width, drawKey]);

  /* ----- mark search matches and the opened evidence's excerpt on the page ----- */
  const search = useMemo(() => (pages && submitted ? searchPages(pages, submitted) : { matches: [], truncated: false }), [pages, submitted]);
  const activeMatch = picked ?? (initialMatch ? Math.max(0, search.matches.findIndex((m) => m.page === initialMatch.page && m.index === initialMatch.index)) : 0);
  const setActiveMatch = setPicked;
  const activeOnPage = search.matches[activeMatch]?.page === page ? search.matches.slice(0, activeMatch).filter((m) => m.page === page).length : -1;
  const markExcerpt = !submitted && !!highlight && page === startPage;
  const pageReady = renderState === "ready";
  useEffect(() => {
    const overlay = hitsRef.current, layer = textRef.current, note = excerptNoteRef.current;
    if (!overlay || !layer) return;
    overlay.replaceChildren();
    if (note) note.textContent = "";
    layer.dataset.pdfExcerpt = "";
    if (!pageReady) return;
    // The text layer's text pieces, in reading order. A piece ends a line when the layer puts a <br> after it.
    const nodes: Text[] = [];
    const pieces: TextPiece[] = [];
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!(n as Text).data) continue;
      nodes.push(n as Text);
      pieces.push({ text: (n as Text).data, lineEnd: (n.parentElement?.nextElementSibling?.tagName ?? "") === "BR" });
    }
    const box = overlay.getBoundingClientRect();
    const draw = (r: HighlightRange, attr: string): HTMLElement | null => {
      const range = document.createRange();
      range.setStart(nodes[r.startPiece], r.startOffset);
      range.setEnd(nodes[r.endPiece], r.endOffset);
      let first: HTMLElement | null = null;
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width < 1 || rect.height < 1) continue;
        const d = document.createElement("div");
        d.setAttribute(attr, "");
        d.style.cssText = `position:absolute;left:${rect.left - box.left}px;top:${rect.top - box.top}px;width:${rect.width}px;height:${rect.height}px`;
        overlay.appendChild(d);
        first ??= d;
      }
      return first;
    };
    let focus: HTMLElement | null = null;
    if (submitted && pages) {
      const ranges = findInPieces(pieces, submitted);
      // The page's own matches are the extracted text's; if the layer differs, the first is marked as the active one.
      const active = activeOnPage < 0 ? -1 : Math.min(activeOnPage, ranges.length - 1);
      ranges.forEach((r, i) => {
        const el = draw(r, i === active ? "data-pdf-hit-active" : "data-pdf-hit");
        if (i === active) focus = el;
      });
    } else if (markExcerpt && highlight) {
      for (const candidate of excerptCandidates(highlight)) {
        const r = findInPieces(pieces, candidate, 1)[0];
        if (!r) continue;
        focus = draw(r, "data-pdf-excerpt-hit");
        layer.dataset.pdfExcerpt = candidate === excerptCandidates(highlight)[0] ? "whole" : "start";
        break;
      }
      if (!focus && note) {
        layer.dataset.pdfExcerpt = "none";
        note.textContent = "The captured excerpt could not be located on this page. It may have been edited, or the text layer differs.";
      }
    }
    (focus as HTMLElement | null)?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [pageReady, drawn, submitted, pages, activeOnPage, markExcerpt, highlight]);

  /* ----- keep track of the selection inside the page's text ----- */
  useEffect(() => {
    const onChange = () => {
      const sel = window.getSelection();
      const layer = textRef.current;
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !layer || !layer.contains(sel.anchorNode) || !layer.contains(sel.focusNode)) return setSelection("");
      setSelection(cleanSelection(sel.toString()));
    };
    // pdf.js keeps the end-of-content marker from swallowing drags by raising it while the mouse is down.
    const down = (e: MouseEvent) => textRef.current?.contains(e.target as Node) && textRef.current.classList.add("selecting");
    const up = () => textRef.current?.classList.remove("selecting");
    document.addEventListener("selectionchange", onChange);
    document.addEventListener("mousedown", down);
    document.addEventListener("mouseup", up);
    return () => {
      document.removeEventListener("selectionchange", onChange);
      document.removeEventListener("mousedown", down);
      document.removeEventListener("mouseup", up);
    };
  }, []);

  const goTo = useCallback((n: number, note = "") => {
    setPage(clampPage(n, file.pageCount));
    setSelection("");
    setNotice(note);
    scroller.current?.scrollTo({ top: 0 });
  }, [file.pageCount]);

  /* ----- search ----- */
  const jump = (i: number) => {
    if (search.matches.length === 0) return;
    const at = (i + search.matches.length) % search.matches.length;
    setActiveMatch(at);
    goTo(search.matches[at].page);
  };
  const runSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    setSubmitted(q);
    setActiveMatch(0);
    if (!q || !pages) return;
    // Pressing Enter again on the same query moves to the next match, like a browser's find.
    if (q === submitted && search.matches.length > 0) return jump(activeMatch + 1);
    const first = searchPages(pages, q).matches[0];
    if (first) goTo(first.page);
  };

  /* ----- keyboard: Escape closes, Tab stays inside, PageUp/PageDown turn pages ----- */
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    scroller.current?.focus();
    const key = (e: KeyboardEvent) => {
      const other = document.querySelector('[aria-modal="true"]:not([data-pdf-reader])');
      if (other) return; // a form or confirmation is open on top; it handles its own keys
      const typing = (e.target as HTMLElement | null)?.closest?.("input, textarea, select");
      if (e.key === "Escape") {
        e.stopPropagation();
        closeRef.current();
      } else if (!typing && e.key === "PageDown") {
        e.preventDefault();
        setPage((p) => clampPage(p + 1, file.pageCount));
      } else if (!typing && e.key === "PageUp") {
        e.preventDefault();
        setPage((p) => clampPage(p - 1, file.pageCount));
      } else if (e.key === "Tab" && dialogRef.current) {
        const items = [...dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
        if (items.length === 0) return;
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      if (previous && document.contains(previous)) previous.focus();
    };
  }, [file.pageCount]);

  const zoomBy = (dir: 1 | -1) => {
    const now = scale;
    const next = dir > 0 ? ZOOMS.find((z) => z > now + 0.01) : [...ZOOMS].reverse().find((z) => z < now - 0.01);
    if (next) setZoom(next);
  };

  const sourceState = !source ? "missing" : source.deletedAt !== undefined ? "deleted" : "ok";
  const canCapture = sourceState === "ok" && selection.length > 0;
  const capture = () => {
    // Read the live selection again at the moment of the click; the stored text is the fallback.
    const sel = window.getSelection();
    const layer = textRef.current;
    const live = sel && layer && !sel.isCollapsed && layer.contains(sel.anchorNode) ? cleanSelection(sel.toString()) : "";
    const text = live || selection;
    if (text) onCapture({ text, page });
  };

  const textMessage =
    status === "no-text" ? "This PDF has no selectable text. It looks like a scan, and reading scanned pages needs OCR, which Scholara does not do yet. You can still read it, but search and text capture are unavailable."
    : status === "failed" ? file.extraction.error ?? EXTRACTION_LABELS.failed
    : status === "pending" || status === "extracting" ? `Reading the text${progress ? ` (page ${progress.done} of ${progress.total})` : ""}… Search will be available when it finishes.`
    : file.extraction.error ?? "";

  return createPortal(
    <div
      ref={dialogRef}
      data-pdf-reader
      data-pdf-file={file.id}
      data-pdf-current-page={page}
      data-pdf-page-state={renderState}
      data-pdf-scale={scale.toFixed(2)}
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${uid}-title`}
      className="fixed inset-0 z-50 flex flex-col bg-bg text-fg"
    >
      <header className="shrink-0 border-b border-line bg-surface">
        <div className="flex items-center gap-2 px-3 py-2">
          <IconButton label="Close PDF reader" onClick={onClose} className="h-8 w-8"><X size={16} /></IconButton>
          <div className="min-w-0 flex-1">
            <h2 id={`${uid}-title`} className="flex items-center gap-1.5 truncate text-[13px] font-semibold text-fg"><FileText size={14} className="shrink-0 text-muted" /> <span className="truncate">{file.filename}</span></h2>
            <p data-pdf-source className="truncate text-[11px] text-muted">
              {source ? <>{[authorsLine(source), source.year].filter(Boolean).join(" · ")}{authorsLine(source) || source.year ? " · " : ""}{source.title}</> : "Its source is not in your library"} · {file.pageCount} {file.pageCount === 1 ? "page" : "pages"} · {formatBytes(file.size)}
            </p>
          </div>
          {sourceState === "ok" && (
            <button type="button" onClick={onViewSource} className={`${btn} max-sm:hidden`} data-pdf-view-source>View source</button>
          )}
          <button
            type="button"
            data-pdf-capture
            aria-disabled={!canCapture}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => canCapture && capture()}
            title={sourceState !== "ok" ? "Restore the source to capture evidence" : selection ? "Save the selected text as evidence" : "Select text on the page first"}
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-xs font-medium text-accent-ink transition-colors ${canCapture ? "bg-accent-strong hover:bg-accent-strong/90" : "bg-accent-strong/40"}`}
          >
            <Quote size={13} /> <span className="max-sm:sr-only">Capture as evidence</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-3 py-2">
          <div role="group" aria-label="Page navigation" className="flex items-center gap-1">
            <IconButton label="Previous page" onClick={() => goTo(page - 1)} disabled={page <= 1}><ChevronLeft size={16} /></IconButton>
            <label className="sr-only" htmlFor={`${uid}-page`}>Page number</label>
            <input
              id={`${uid}-page`}
              inputMode="numeric"
              value={pageDraft ?? String(page)}
              onChange={(e) => setPageDraft(e.target.value.replace(/\D/g, "").slice(0, 6))}
              onBlur={() => setPageDraft(null)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  const n = Number(pageDraft);
                  if (pageDraft && Number.isFinite(n)) goTo(n, n < 1 || n > file.pageCount ? `This PDF has pages 1 to ${file.pageCount}.` : "");
                  setPageDraft(null);
                }
              }}
              className="h-8 w-12 rounded-md border border-line bg-bg px-1 text-center text-xs text-fg"
            />
            <span className="text-xs text-muted" data-pdf-page-count>of {file.pageCount}</span>
            <IconButton label="Next page" onClick={() => goTo(page + 1)} disabled={page >= file.pageCount}><ChevronRight size={16} /></IconButton>
          </div>

          <div role="group" aria-label="Zoom" className="flex items-center gap-1">
            <IconButton label="Zoom out" onClick={() => zoomBy(-1)} disabled={scale <= ZOOMS[0] + 0.01}><ZoomOut size={16} /></IconButton>
            <span data-pdf-zoom className="w-11 text-center text-xs text-muted">{Math.round(scale * 100)}%</span>
            <IconButton label="Zoom in" onClick={() => zoomBy(1)} disabled={scale >= ZOOMS[ZOOMS.length - 1] - 0.01}><ZoomIn size={16} /></IconButton>
            <IconButton label="Fit page width" onClick={() => setZoom("fit")} active={zoom === "fit"}><Maximize2 size={15} /></IconButton>
          </div>

          <form onSubmit={runSearch} role="search" className="flex min-w-[180px] flex-1 items-center gap-1.5">
            <div className="relative min-w-0 flex-1">
              <Search size={13} aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
              <input
                type="search"
                aria-label="Search this PDF"
                placeholder={status === "done" ? "Search this PDF" : "Search unavailable"}
                disabled={status !== "done" || !pages}
                value={query}
                onChange={(e) => { setQuery(e.target.value); if (!e.target.value.trim()) { setSubmitted(""); } }}
                onKeyDown={(e) => { if (e.key === "Enter" && e.shiftKey && submitted && query.trim() === submitted) { e.preventDefault(); jump(activeMatch - 1); } }}
                className="h-8 w-full rounded-md border border-line bg-bg pl-8 pr-2 text-xs text-fg placeholder:text-muted disabled:opacity-50"
              />
            </div>
            {submitted && (
              <>
                <span data-pdf-search-count role="status" className="whitespace-nowrap text-[11px] text-muted">
                  {search.matches.length === 0 ? "No matches" : `Match ${activeMatch + 1} of ${search.matches.length}${search.truncated ? "+" : ""}, page ${search.matches[activeMatch]?.page ?? page}`}
                </span>
                <IconButton label="Previous match" onClick={() => jump(activeMatch - 1)} disabled={search.matches.length === 0}><ChevronUp size={15} /></IconButton>
                <IconButton label="Next match" onClick={() => jump(activeMatch + 1)} disabled={search.matches.length === 0}><ChevronDown size={15} /></IconButton>
              </>
            )}
          </form>
        </div>

        {(sourceState !== "ok" || textMessage || notice || externalNotice || highlight) && (
          <div className="space-y-1 border-t border-line px-3 py-2 text-[11px] leading-relaxed">
            {sourceState !== "ok" && (
              <p data-pdf-source-warning={sourceState} className="flex flex-wrap items-center gap-1 text-amber-200">
                <TriangleAlert size={12} className="shrink-0" />
                {sourceState === "deleted" ? "This PDF’s source is deleted, so evidence cannot be captured from it." : "This PDF’s source is no longer in your library, so evidence cannot be captured from it."}
                {sourceState === "deleted" && <button type="button" onClick={onRestoreSource} className="rounded px-1 font-medium text-accent underline-offset-2 hover:underline">Restore source</button>}
              </p>
            )}
            {textMessage && (
              <p data-pdf-text-status={status} className={`flex flex-wrap items-center gap-1 ${status === "failed" || status === "no-text" ? "text-amber-200" : "text-muted"}`}>
                {(status === "failed" || status === "no-text") && <TriangleAlert size={12} className="shrink-0" />}
                {textMessage}
                {status === "failed" && <button type="button" onClick={onRetryExtraction} className="inline-flex items-center gap-1 rounded px-1 font-medium text-accent underline-offset-2 hover:underline"><RotateCcw size={11} /> Try again</button>}
              </p>
            )}
            <p role="status" className="empty:hidden text-muted" data-pdf-notice>{notice}</p>
            <p role="status" ref={excerptNoteRef} className="empty:hidden text-amber-200" data-pdf-excerpt-note />
            <p role="status" className="empty:hidden text-fg" data-pdf-saved-notice>{externalNotice}</p>
          </div>
        )}
      </header>

      {search.matches.length > 0 && (
        <ul aria-label="Search results" data-pdf-results className="max-h-32 shrink-0 divide-y divide-line/60 overflow-y-auto border-b border-line bg-surface/60 text-xs">
          {search.matches.slice(0, 100).map((m, i) => (
            <li key={`${m.page}-${m.index}`}>
              <button type="button" onClick={() => jump(i)} aria-current={i === activeMatch ? "true" : undefined} className={`flex w-full items-baseline gap-2 px-3 py-1.5 text-left hover:bg-elevated ${i === activeMatch ? "bg-accent-soft" : ""}`}>
                <span className="w-14 shrink-0 text-muted">Page {m.page}</span>
                <span className="min-w-0 truncate text-fg">{m.snippet.slice(0, m.matchStart)}<mark className="rounded bg-accent/30 px-0.5 text-fg">{m.snippet.slice(m.matchStart, m.matchEnd)}</mark>{m.snippet.slice(m.matchEnd)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <div ref={scroller} tabIndex={0} aria-label={`Page ${page} of ${file.pageCount}`} className="min-h-0 flex-1 overflow-auto bg-[#17181b] p-4 outline-none">
        {load.kind === "loading" && <p data-pdf-loading className="py-16 text-center text-sm text-muted">Opening PDF…</p>}
        {load.kind === "error" && (
          <div role="alert" data-pdf-error={load.why} className="mx-auto max-w-md py-16 text-center">
            <TriangleAlert size={22} className="mx-auto text-amber-200" />
            <p className="mt-3 text-sm font-medium text-fg">
              {load.why === "missing" ? "The stored copy of this PDF is missing." : load.why === "engine" ? "The PDF reader could not be loaded." : "This PDF could not be opened."}
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-muted">
              {load.why === "engine"
                ? "Check your connection and reopen it."
                : "Its stored data may be damaged. Evidence captured from it is kept. You can remove this PDF from its source and import the file again."}
            </p>
          </div>
        )}
        {load.kind === "ready" && (
          <div className="mx-auto w-fit">
            <div className="relative bg-white shadow-lg" style={{ minHeight: 120 }}>
              <canvas ref={canvasRef} className="block" aria-hidden />
              <div ref={hitsRef} aria-hidden data-pdf-hits className="pdf-hits pointer-events-none absolute inset-0" />
              <div ref={textRef} className="pdf-text-layer" data-pdf-text-layer aria-label={`Text of page ${page}`} />
              {renderState === "rendering" && <p className="absolute inset-0 flex items-center justify-center text-xs text-neutral-500" data-pdf-rendering>Rendering page {page}…</p>}
            </div>
            {renderState === "error" && <p role="alert" data-pdf-render-error className="mt-3 text-center text-xs text-amber-200">Page {page} could not be drawn.</p>}
          </div>
        )}
      </div>
      <p aria-live="polite" className="sr-only">{`Page ${page} of ${file.pageCount}`}</p>
    </div>,
    document.body,
  );
}
