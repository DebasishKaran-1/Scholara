"use client";
import { ArrowLeft, BookOpen, FileText, NotebookPen, Quote, Search, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import {
  evidenceSnippet, MAX_HITS_PER_FILE, MIN_QUERY, RESULT_KIND_LABELS, SECTION_PAGE, SKIP_LABELS, sourceFields,
  type EvidenceMatch, type GlobalHit, type ResultKind, type Segment, type SourceState,
} from "@/lib/research-search";
import { EVIDENCE_TYPE_LABELS } from "@/lib/evidence";
import type { Evidence, PdfFile, Source } from "@/lib/types";
import type { MemoryKind, ResearchSearch } from "./useResearchSearch";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const linkBtn = "rounded px-1 text-[11px] font-medium text-accent underline-offset-2 hover:underline";
const moreBtn = "mt-2 h-7 w-full rounded-md border border-line text-[11px] font-medium text-fg hover:bg-elevated";
const KINDS: ResultKind[] = ["source", "excerpt", "note", "pdf"];
const ICONS = { source: BookOpen, excerpt: Quote, note: NotebookPen, pdf: FileText } as const;

export interface ResearchSearchViewProps {
  search: ResearchSearch;
  /** Every imported PDF. */
  files: PdfFile[];
  /** Every source record, deleted ones included. */
  sources: Source[];
  evidence: Evidence[];
  /** The PDF library's state: PDF text can be searched only when it is ready. */
  status: "loading" | "ready" | "unavailable";
  onOpenHit: (hit: GlobalHit, query: string) => void;
  /** Shows the evidence record in the Evidence tab. */
  onOpenEvidence: (id: string) => void;
  /** Opens the PDF page an evidence record was captured from. */
  onOpenEvidencePdf: (id: string) => void;
  /** Shows a source: its detail, or for a deleted source its entry under Deleted sources. Never restores. */
  onOpenSource: (id: string, state: SourceState) => void;
  onBack: () => void;
}

function Marked({ segments }: { segments: Segment[] }) {
  return (
    <>
      {segments.map((s, i) => (s.hit ? <mark key={i} className="rounded bg-accent/30 px-0.5 text-fg">{s.text}</mark> : <span key={i}>{s.text}</span>))}
    </>
  );
}

function StateBadge({ state }: { state: SourceState }) {
  if (state === "active") return null;
  return <span data-research-badge={state} data-pdf-search-badge={state} className="ml-1.5 rounded bg-amber-400/15 px-1.5 py-0.5 text-[10px] text-amber-200">{state === "deleted" ? "source deleted" : "no source"}</span>;
}

/**
 * Unified research search, shown inside the Sources panel: PDF text, evidence excerpts, evidence notes and source
 * metadata, each in its own labelled section. Results follow changes to the library while open. Long result lists are
 * shown a page at a time.
 */
export default function ResearchSearchView(p: ResearchSearchViewProps) {
  const { search: s } = p;
  const { ui } = s;
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);

  const sourceMap = useMemo(() => new Map(p.sources.map((x) => [x.id, x])), [p.sources]);
  const evidenceMap = useMemo(() => new Map(p.evidence.map((x) => [x.id, x])), [p.evidence]);
  const fileIds = useMemo(() => new Set(p.files.map((f) => f.id)), [p.files]);
  const liveSources = useMemo(() => p.sources.filter((x) => x.deletedAt === undefined).sort((a, b) => a.title.localeCompare(b.title)), [p.sources]);

  // A file removed since the last scan is dropped at once, before the rescan finishes.
  const pdf = s.pdf.result;
  const pdfResults = useMemo(() => (pdf ? pdf.results.filter((r) => fileIds.has(r.fileId)) : []), [pdf, fileIds]);
  const pdfHits = pdfResults.reduce((n, r) => n + r.total, 0);
  const counts: Record<ResultKind, number> = { source: s.memory.sources.length, excerpt: s.memory.excerpts.length, note: s.memory.notes.length, pdf: pdfHits };
  const pdfCountText = s.pdf.searching ? "…" : `${pdfHits}${pdf?.truncated ? "+" : ""}`;
  const total = counts.source + counts.excerpt + counts.note + counts.pdf;
  const show = (k: ResultKind) => ui.filter === "all" || ui.filter === k;

  const sourceTitle = (id: string) => sourceMap.get(id)?.title;
  const statusText = !s.ready
    ? ""
    : [
        total === 0 && !s.pdf.searching ? "No matches" : `${plural(total, "result")}${pdf?.truncated ? "+" : ""}`,
        s.pdf.searching ? `searching PDFs${s.pdf.progress && s.pdf.progress.total > 0 ? ` ${Math.min(s.pdf.progress.done + 1, s.pdf.progress.total)} of ${s.pdf.progress.total}` : ""}…` : "",
        s.pdf.updating ? "updating…" : "",
      ].filter(Boolean).join(" · ");

  const more = (kind: MemoryKind, list: unknown[]) =>
    list.length > ui.shown[kind] && (
      <button type="button" data-research-more={kind} onClick={() => s.showMore(kind)} className={moreBtn}>
        Show {Math.min(SECTION_PAGE, list.length - ui.shown[kind])} more ({list.length - ui.shown[kind]} remaining)
      </button>
    );

  const sectionHead = (kind: ResultKind, n: string) => {
    const Icon = ICONS[kind];
    return (
      <h3 className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted">
        <Icon size={12} aria-hidden /> {RESULT_KIND_LABELS[kind]} <span className="font-normal normal-case tracking-normal">({n})</span>
      </h3>
    );
  };

  const evidenceItem = (m: EvidenceMatch) => {
    const e = evidenceMap.get(m.evidenceId);
    if (!e) return null;
    const title = sourceTitle(m.sourceId);
    const pdfFile = m.pdf ? p.files.find((f) => f.id === m.pdf!.fileId) : undefined;
    const kindLabel = m.kind === "excerpt" ? "Excerpt" : "Note";
    return (
      <li key={`${m.kind}-${m.evidenceId}`} data-research-hit={m.kind} data-evidence-id={m.evidenceId} className="py-2">
        <button
          type="button"
          data-research-open
          onClick={() => p.onOpenEvidence(m.evidenceId)}
          aria-label={`Go to evidence ${m.kind === "excerpt" ? "excerpt" : "note"}: ${e.excerpt.slice(0, 60)}`}
          className="block w-full rounded px-1 py-0.5 text-left hover:bg-elevated"
        >
          <span className="flex flex-wrap items-center gap-1 text-[10px] text-muted">
            <span className="rounded bg-accent-soft px-1.5 py-0.5 font-medium text-fg">{kindLabel}</span>
            <span>{EVIDENCE_TYPE_LABELS[m.evidenceType]}</span>
            {m.count > 1 && <span>· {plural(m.count, "match", "matches")}</span>}
          </span>
          <span className={`mt-1 block break-words text-xs leading-relaxed text-fg ${m.kind === "excerpt" ? "font-serif" : ""}`}>
            <Marked segments={evidenceSnippet(e, m.kind, ui.committed)} />
          </span>
          {m.kind === "note" && <span className="mt-0.5 block truncate text-[11px] text-muted">On: {e.excerpt}</span>}
        </button>
        <p className="mt-1 break-words px-1 text-[11px] text-muted">
          {title ?? `Source not found (id ${m.sourceId})`}
          <StateBadge state={m.sourceState} />
        </p>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 px-0.5">
          <button type="button" className={linkBtn} onClick={() => p.onOpenEvidence(m.evidenceId)}>Go to evidence</button>
          {m.pdf && pdfFile && <button type="button" data-research-open-pdf className={linkBtn} onClick={() => p.onOpenEvidencePdf(m.evidenceId)} aria-label={`Open PDF page ${m.pdf.page} of ${pdfFile.filename}`}>Open PDF page {m.pdf.page}</button>}
          {m.pdf && !pdfFile && p.status === "ready" && <span data-research-pdf-removed className="text-[11px] text-amber-200">PDF removed</span>}
        </div>
      </li>
    );
  };

  return (
    <div data-pdf-search data-research-search className="p-3">
      <button type="button" onClick={p.onBack} className="mb-3 flex items-center gap-1.5 rounded px-1 text-xs text-muted hover:text-fg">
        <ArrowLeft size={13} /> Back to library
      </button>
      <h2 className="text-sm font-semibold text-fg">Search research</h2>
      <p className="mt-1 text-[11px] leading-relaxed text-muted">Searches PDF text, evidence excerpts, your notes and source details, in this browser. Nothing is uploaded.</p>

      <form onSubmit={(e) => { e.preventDefault(); s.submit(); }} role="search" className="relative mt-3">
        <Search size={13} aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
        <input
          ref={inputRef}
          type="search"
          aria-label="Search research"
          placeholder="Search PDFs, evidence, notes and sources"
          value={ui.text}
          onChange={(e) => s.setText(e.target.value)}
          className="w-full rounded-md border border-line bg-surface py-1.5 pl-8 pr-2.5 text-xs text-fg placeholder:text-muted"
        />
      </form>

      <div className="mt-2.5 space-y-2">
        <label className="flex items-center gap-2 text-[11px] text-muted">
          <span className="shrink-0">In</span>
          <select aria-label="Limit to one source" value={ui.sourceId} onChange={(e) => s.setSourceId(e.target.value)} className="min-w-0 flex-1 rounded-md border border-line bg-surface px-2 py-1 text-xs text-fg">
            <option value="">All sources</option>
            {liveSources.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
          </select>
        </label>
        <label className="flex items-start gap-2 text-[11px] leading-relaxed text-muted">
          <input type="checkbox" checked={ui.includeDeleted} onChange={(e) => s.setIncludeDeleted(e.target.checked)} className="mt-0.5" />
          <span>Include deleted sources<span className="block">Their PDFs, evidence and details are searched. Nothing is restored.</span></span>
        </label>
      </div>

      {s.ready && (
        <div role="group" aria-label="Result types" className="mt-3 flex flex-wrap gap-1">
          {(["all", ...KINDS] as const).map((k) => (
            <button
              key={k}
              type="button"
              data-research-filter={k}
              aria-pressed={ui.filter === k}
              onClick={() => s.setFilter(k)}
              className={`h-7 rounded-md border px-2 text-[11px] font-medium transition-colors ${ui.filter === k ? "border-accent bg-accent-soft text-fg" : "border-line text-muted hover:text-fg"}`}
            >
              {k === "all" ? "All" : RESULT_KIND_LABELS[k]} ({k === "all" ? `${total}${s.pdf.searching ? "…" : ""}` : k === "pdf" ? pdfCountText : counts[k]})
            </button>
          ))}
        </div>
      )}

      <p role="status" aria-live="polite" data-research-search-status data-pdf-search-status className="mt-3 min-h-4 text-[11px] text-muted">{statusText}</p>

      {!s.ready && <p className="mt-2 text-xs text-muted">Type at least {MIN_QUERY} characters.</p>}

      {s.ready && show("source") && s.memory.sources.length > 0 && (
        <section aria-label={RESULT_KIND_LABELS.source} data-research-section="source" className="mt-3">
          {sectionHead("source", String(counts.source))}
          <ul className="mt-1 divide-y divide-line/60">
            {s.memory.sources.slice(0, ui.shown.source).map((m) => {
              const src = sourceMap.get(m.sourceId);
              if (!src) return null;
              const fields = sourceFields(src, m.fields, ui.committed);
              const title = fields.find((f) => f.field === "title");
              return (
                <li key={m.sourceId} data-research-hit="source" data-source-id={m.sourceId} className="py-2">
                  <button type="button" data-research-open onClick={() => p.onOpenSource(m.sourceId, m.sourceState)} aria-label={`Open source: ${src.title}`} className="block w-full rounded px-1 py-0.5 text-left hover:bg-elevated">
                    <span className="block break-words text-xs font-medium text-fg">{title ? <Marked segments={title.segments} /> : src.title}<StateBadge state={m.sourceState} /></span>
                    {fields.filter((f) => f.field !== "title").map((f) => (
                      <span key={f.field} data-research-field={f.field} className="mt-0.5 block break-words text-[11px] text-muted">{f.label}: <span className="text-fg"><Marked segments={f.segments} /></span></span>
                    ))}
                  </button>
                </li>
              );
            })}
          </ul>
          {more("source", s.memory.sources)}
        </section>
      )}

      {s.ready && (["excerpt", "note"] as const).map((kind) => {
        const list = kind === "excerpt" ? s.memory.excerpts : s.memory.notes;
        if (!show(kind) || list.length === 0) return null;
        return (
          <section key={kind} aria-label={RESULT_KIND_LABELS[kind]} data-research-section={kind} className="mt-4">
            {sectionHead(kind, String(list.length))}
            <ul className="mt-1 divide-y divide-line/60">{list.slice(0, ui.shown[kind]).map(evidenceItem)}</ul>
            {more(kind, list)}
          </section>
        );
      })}

      {s.ready && show("pdf") && (
        <section aria-label={RESULT_KIND_LABELS.pdf} data-research-section="pdf" className="mt-4">
          {(pdfResults.length > 0 || ui.filter === "pdf" || p.status !== "ready") && sectionHead("pdf", pdfCountText)}
          {p.status === "unavailable" && (
            <p role="alert" data-pdf-search-unavailable className="mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-amber-200"><TriangleAlert size={12} className="mt-0.5 shrink-0" /> PDF storage is not available in this browser, so PDF text cannot be searched.</p>
          )}
          {p.status === "loading" && <p className="mt-2 text-[11px] text-muted">Loading your PDFs…</p>}
          {p.status === "ready" && p.files.length === 0 && ui.filter === "pdf" && <p data-pdf-search-empty className="mt-2 text-xs text-muted">No PDFs imported yet.</p>}

          {pdfResults.length > 0 && pdf && (
            <ul aria-label="PDF search results" data-pdf-search-results className="mt-2 space-y-3">
              {pdfResults.map((r) => {
                const title = sourceTitle(r.sourceId);
                return (
                  <li key={r.fileId} data-pdf-search-file={r.fileId} className="rounded-lg border border-line bg-surface p-2.5">
                    <p className="flex items-start gap-1.5 text-xs font-medium text-fg"><FileText size={12} className="mt-0.5 shrink-0 text-muted" /><span className="min-w-0 break-words">{r.filename}</span></p>
                    <p className="mt-0.5 break-words text-[11px] text-muted">
                      {r.sourceState === "missing" || title === undefined ? "No source in your library" : title}
                      <StateBadge state={r.sourceState} />
                      <span className="ml-1.5">· {plural(r.total, "match", "matches")}</span>
                    </p>
                    <ul className="mt-1.5 divide-y divide-line/60">
                      {r.hits.map((h) => (
                        <li key={`${h.page}-${h.index}`}>
                          <button
                            type="button"
                            data-pdf-search-hit
                            data-research-hit="pdf"
                            aria-label={`Open ${r.filename}, page ${h.page}: ${h.snippet}`}
                            onClick={() => p.onOpenHit(h, pdf.query)}
                            className="flex w-full items-baseline gap-2 rounded px-1 py-1.5 text-left text-xs hover:bg-elevated"
                          >
                            <span className="w-12 shrink-0 text-muted">Page {h.page}</span>
                            <span className="min-w-0 break-words text-fg">{h.snippet.slice(0, h.matchStart)}<mark className="rounded bg-accent/30 px-0.5 text-fg">{h.snippet.slice(h.matchStart, h.matchEnd)}</mark>{h.snippet.slice(h.matchEnd)}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                    {r.total > r.hits.length && (
                      <button type="button" data-pdf-search-more={r.fileId} onClick={() => s.showMoreInFile(r.fileId, r.hits.length)} className={moreBtn}>
                        Show {Math.min(MAX_HITS_PER_FILE, r.total - r.hits.length)} more in this PDF ({r.total - r.hits.length} remaining)
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {pdf?.truncated && (
            <div data-pdf-search-truncated className="mt-2 text-[11px] leading-relaxed text-amber-200">
              <p>Showing the first {pdf.hitCount} PDF matches.{pdf.unsearched > 0 ? ` ${plural(pdf.unsearched, "PDF")} not searched yet.` : ""}</p>
              <button type="button" data-pdf-search-continue onClick={s.searchMorePdfs} className={moreBtn}>
                {pdf.unsearched > 0 ? `Search remaining ${plural(pdf.unsearched, "PDF")}` : "Show more PDF matches"}
              </button>
            </div>
          )}

          {pdf && pdf.skipped.length > 0 && (
            <div data-pdf-search-skipped className="mt-3 rounded-md border border-line p-2.5">
              <p className="flex items-start gap-1.5 text-[11px] text-amber-200"><TriangleAlert size={12} className="mt-0.5 shrink-0" /> {plural(pdf.skipped.length, "PDF")} could not be searched:</p>
              <ul aria-label="PDFs that could not be searched" className="mt-1 space-y-0.5 text-[11px] text-muted">
                {pdf.skipped.map((x) => <li key={x.fileId} className="break-words"><span className="text-fg">{x.filename}</span>: {SKIP_LABELS[x.reason]}</li>)}
              </ul>
            </div>
          )}
        </section>
      )}
      {s.ready && ui.filter !== "all" && ui.filter !== "pdf" && counts[ui.filter] === 0 && (
        <p data-research-none className="mt-3 text-xs text-muted">No {RESULT_KIND_LABELS[ui.filter].toLowerCase()} match.</p>
      )}
    </div>
  );
}
