"use client";
import { Check, FileText, Paperclip, Plus, RotateCcw, Search, Trash2 } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import Collapsible from "@/components/ui/Collapsible";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import IconButton from "@/components/ui/IconButton";
import { matchesQuery } from "@/lib/source-search";
import { authorsLine, sourceBadge } from "@/lib/sources";
import { formatBytes } from "@/lib/pdf-files";
import { keptSentence, removalSentence, totalsOf, type DeletionImpact, type RemovalImpact } from "@/lib/pdf-lifecycle";
import type { Evidence, PdfFile, Source } from "@/lib/types";
import ResearchSearchView from "./ResearchSearchView";
import type { GlobalHit, SourceState } from "@/lib/research-search";
import type { ResearchSearch } from "./useResearchSearch";
import SourceDetail, { type SourcePdfProps, type UsedIn } from "./SourceDetail";

export type SourcesView = "document" | "library";

export interface SourcesPanelProps {
  /** Active (not deleted) sources: the whole library. */
  sources: Source[];
  deleted: Source[];
  /** Sources attached to the open document, in attachment order. */
  attachedHere: Source[];
  hasActiveDoc: boolean;
  citesHere: (id: string) => number;
  view: SourcesView;
  onViewChange: (v: SourcesView) => void;
  detailId: string | null;
  onDetail: (id: string | null) => void;
  highlightedId: string | null;
  onAdd: (prefillTitle?: string) => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
  onRestore: (id: string) => void;
  onAttach: (id: string) => void;
  /** Returns a message when the detach was refused, otherwise null. */
  onDetach: (id: string) => string | null;
  usageOf: (id: string) => { citations: number; documents: number };
  usedIn: (id: string) => UsedIn[];
  /** The unified research search. Its state lives in the workspace, so it survives tab switches. */
  research: {
    search: ResearchSearch;
    evidence: Evidence[];
    onOpenEvidence: (id: string) => void;
    onOpenEvidencePdf: (id: string) => void;
    onOpenSource: (id: string, state: SourceState) => void;
  };
  /** Imported PDFs. A source may have none, one or several. */
  pdf: {
    status: SourcePdfProps["status"];
    filesFor: (sourceId: string) => PdfFile[];
    progress: SourcePdfProps["progress"];
    evidenceCount: (fileId: string) => number;
    /** Opens the import dialog, optionally with a source already chosen. */
    onImport: (sourceId?: string) => void;
    onOpen: (fileId: string) => void;
    /** Opens the reader on a hit of the library-wide search. */
    onOpenHit: (hit: GlobalHit, query: string) => void;
    /** Resolves true when the file was removed. */
    onRemove: (fileId: string) => Promise<boolean>;
    onRetry: (fileId: string) => void;
    /** What deleting a source leaves in place. */
    impactOf: (sourceId: string) => DeletionImpact;
    /** What removing one PDF means. */
    removalOf: (file: PdfFile) => RemovalImpact;
    /** Every imported file, whatever its source. */
    allFiles: PdfFile[];
    /** Files whose source id matches no record at all. Listed only. */
    unattached: PdfFile[];
    /** Bytes or text with no file record. Listed only. */
    leftovers: string[];
    /** Removes leftovers. Resolves true on success. Only called after a confirmation. */
    onCleanLeftovers: () => Promise<boolean>;
  };
}

const PAGE = 50;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const outline = "rounded-md border border-line text-xs font-medium text-fg hover:bg-elevated";

export default function SourcesPanel(p: SourcesPanelProps) {
  const [pendingRemove, setPendingRemove] = useState<Source | null>(null);
  const [pendingPdf, setPendingPdf] = useState<PdfFile | null>(null);
  const [pdfNotice, setPdfNotice] = useState("");
  const [pendingClean, setPendingClean] = useState(false);
  const searchingPdfs = p.research.search.ui.open;
  const searchBtn = useRef<HTMLButtonElement>(null);
  const [expandedDeleted, setExpandedDeleted] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState({ query: "", count: PAGE });
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const lastDetail = useRef<string | null>(null);
  const deferredQuery = useDeferredValue(query);

  const attachedIds = useMemo(() => new Set(p.attachedHere.map((s) => s.id)), [p.attachedHere]);
  const detail = p.detailId ? p.sources.find((s) => s.id === p.detailId) ?? null : null;

  const filtered = useMemo(
    () => (deferredQuery.trim() ? p.sources.filter((s) => matchesQuery(s, deferredQuery)) : p.sources),
    [p.sources, deferredQuery],
  );
  const limit = shown.query === deferredQuery ? shown.count : PAGE;
  const list = p.view === "library" ? filtered : p.attachedHere;
  const visible = p.view === "library" ? list.slice(0, limit) : list;

  // Return focus to the row that was open (or the Add button) when the detail view closes.
  useEffect(() => {
    if (p.detailId) {
      lastDetail.current = p.detailId;
      return;
    }
    const last = lastDetail.current;
    if (!last) return;
    lastDetail.current = null;
    requestAnimationFrame(() => (document.getElementById(`source-open-${last}`) ?? addRef.current)?.focus());
  }, [p.detailId]);

  const toggleAttach = (s: Source) => {
    if (attachedIds.has(s.id)) {
      const refused = p.onDetach(s.id);
      setNotice(refused ? { id: s.id, text: refused } : null);
    } else {
      setNotice(null);
      p.onAttach(s.id);
    }
  };

  const confirmDescription = (s: Source) => {
    const u = p.usageOf(s.id);
    const kept = keptSentence(p.pdf.impactOf(s.id));
    const base = u.citations > 0
      ? `It is cited ${plural(u.citations, "time")} in ${plural(u.documents, "document")}. Those citations will show as a deleted source until you restore it. Nothing is lost: you can restore it from Deleted sources.`
      : "It is not cited anywhere. You can restore it later from Deleted sources.";
    // PDFs are never deleted with the source; say so, and that restoring reconnects them.
    return kept ? `${base} ${kept} No PDF is deleted, and restoring the source reconnects them.` : base;
  };

  const confirm = pendingRemove && (
    <ConfirmDialog
      title={`Delete “${pendingRemove.title}”?`}
      description={confirmDescription(pendingRemove)}
      confirmLabel="Delete source"
      onConfirm={() => {
        // The delete button is about to disappear, so decide now where keyboard focus should land.
        const at = visible.findIndex((x) => x.id === pendingRemove.id);
        const neighbour = at === -1 ? undefined : (visible[at + 1] ?? visible[at - 1]);
        p.onDelete(pendingRemove.id);
        setPendingRemove(null);
        requestAnimationFrame(() => {
          const next = neighbour ? document.getElementById(`source-open-${neighbour.id}`) : null;
          (next ?? addRef.current)?.focus();
        });
      }}
      onCancel={() => setPendingRemove(null)}
    />
  );

  const removePdfDialog = pendingPdf && (
    <ConfirmDialog
      title={`Remove “${pendingPdf.filename}”?`}
      description={removalSentence(pendingPdf, p.pdf.removalOf(pendingPdf))}
      confirmLabel="Remove PDF"
      onConfirm={async () => {
        const target = pendingPdf;
        setPendingPdf(null);
        const ok = await p.pdf.onRemove(target.id);
        setPdfNotice(ok ? `Removed “${target.filename}”.` : `“${target.filename}” could not be removed.`);
      }}
      onCancel={() => setPendingPdf(null)}
    />
  );

  if (detail) {
    const attached = p.hasActiveDoc ? attachedIds.has(detail.id) : null;
    return (
      <>
        <SourceDetail
          source={detail}
          pdf={{ status: p.pdf.status, files: p.pdf.filesFor(detail.id), progress: p.pdf.progress, evidenceCount: p.pdf.evidenceCount, onImport: () => p.pdf.onImport(detail.id), onOpen: p.pdf.onOpen, onRemove: setPendingPdf, onRetry: p.pdf.onRetry }}
          backLabel={searchingPdfs ? "Back to search" : p.view === "library" ? "Back to library" : "Back to this document"}
          usedIn={p.usedIn(detail.id)}
          attachedHere={attached}
          citesHere={p.citesHere(detail.id)}
          notice={notice?.id === detail.id ? notice.text : null}
          onBack={() => { setNotice(null); p.onDetail(null); }}
          onEdit={() => p.onEdit(detail.id)}
          onDelete={() => setPendingRemove(detail)}
          onToggleAttach={() => toggleAttach(detail)}
        />
        {pdfNotice && <p role="status" className="px-3 pb-3 text-[11px] text-fg">{pdfNotice}</p>}
        {confirm}
        {removePdfDialog}
      </>
    );
  }

  if (searchingPdfs) {
    return (
      <ResearchSearchView
        search={p.research.search}
        files={p.pdf.allFiles}
        sources={[...p.sources, ...p.deleted]}
        evidence={p.research.evidence}
        status={p.pdf.status}
        onOpenHit={p.pdf.onOpenHit}
        onOpenEvidence={p.research.onOpenEvidence}
        onOpenEvidencePdf={p.research.onOpenEvidencePdf}
        onOpenSource={p.research.onOpenSource}
        onBack={() => { p.research.search.setOpen(false); requestAnimationFrame(() => searchBtn.current?.focus()); }}
      />
    );
  }

  const row = (s: Source) => {
    const attached = attachedIds.has(s.id);
    const cites = p.citesHere(s.id);
    return (
      <li
        key={s.id}
        id={`source-${s.id}`}
        className={`group rounded-lg border bg-surface p-3.5 transition-colors ${p.highlightedId === s.id ? "border-accent" : "border-line"}`}
      >
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 rounded bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent">{sourceBadge(s.id)}</span>
          <button
            type="button"
            id={`source-open-${s.id}`}
            onClick={() => p.onDetail(s.id)}
            className="min-w-0 flex-1 rounded text-left"
          >
            <span className="block text-[13px] font-medium leading-snug text-fg">{s.title}</span>
            <span className="mt-1 block text-xs text-muted">{[authorsLine(s), s.year].filter(Boolean).join(" · ")}</span>
            {s.containerTitle && <span className="block text-xs text-muted">{s.containerTitle}</span>}
            {p.pdf.filesFor(s.id).length > 0 && <span data-source-has-pdf className="mt-1 inline-flex items-center gap-1 text-[11px] text-muted"><FileText size={11} /> {plural(p.pdf.filesFor(s.id).length, "PDF")}</span>}
          </button>
          <div className="flex shrink-0 items-center gap-0.5">
            {p.hasActiveDoc && (
              <IconButton
                label={attached ? `Detach ${s.title} from this document` : `Attach ${s.title} to this document`}
                onClick={() => toggleAttach(s)}
                aria-disabled={attached && cites > 0 ? true : undefined}
                className={`h-6 w-6 ${attached ? "text-accent" : ""} ${attached && cites > 0 ? "opacity-60" : ""}`}
              >
                {attached ? <Check size={13} /> : <Paperclip size={13} />}
              </IconButton>
            )}
            <IconButton label={`Delete ${s.title}`} onClick={() => setPendingRemove(s)} className="h-6 w-6 opacity-0 focus-visible:opacity-100 group-hover:opacity-100">
              <Trash2 size={13} />
            </IconButton>
          </div>
        </div>
        {p.view === "document" && cites > 0 && <p className="mt-1.5 text-[11px] text-muted">Cited {plural(cites, "time")} in this document</p>}
        {s.abstract && p.view === "library" && <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-muted">{s.abstract}</p>}
        {notice?.id === s.id && <p role="alert" className="mt-2 text-[11px] leading-relaxed text-amber-200">{notice.text}</p>}
      </li>
    );
  };

  const tab = (v: SourcesView, text: string, n: number) => (
    <button
      type="button"
      aria-pressed={p.view === v}
      onClick={() => p.onViewChange(v)}
      className={`flex h-7 flex-1 items-center justify-center rounded text-xs font-medium transition-colors ${p.view === v ? "bg-accent-soft text-fg" : "text-muted hover:text-fg"}`}
    >
      {text} <span className="ml-1 text-muted">({n})</span>
    </button>
  );

  return (
    <div className="p-3">
      <div className="flex gap-2">
        <button ref={addRef} type="button" onClick={() => p.onAdd()} className={`flex h-8 flex-1 items-center justify-center gap-1.5 ${outline}`}>
          <Plus size={14} /> Add source
        </button>
        <button type="button" onClick={() => p.pdf.onImport()} className={`flex h-8 flex-1 items-center justify-center gap-1.5 ${outline}`}>
          <FileText size={14} /> Import PDF
        </button>
      </div>
      {(p.pdf.allFiles.length > 0 || p.sources.length > 0 || p.deleted.length > 0 || p.research.evidence.length > 0) && (
        <button ref={searchBtn} type="button" data-pdf-search-open data-research-search-open onClick={() => p.research.search.setOpen(true)} className={`mt-2 flex h-8 w-full items-center justify-center gap-1.5 ${outline}`}>
          <Search size={14} /> Search research
        </button>
      )}
      <p className="mt-2 text-[11px] text-muted">PDFs are stored in this browser only. Nothing is uploaded.</p>

      <div role="group" aria-label="Which sources to show" className="mt-3 flex gap-1 rounded-md border border-line bg-bg p-0.5">
        {tab("document", "This document", p.attachedHere.length)}
        {tab("library", "Library", p.sources.length)}
      </div>

      {p.view === "library" && p.sources.length > 0 && (
        <div className="relative mt-3">
          <Search size={13} aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
          <input
            type="search"
            aria-label="Search library"
            placeholder="Search title, author, year or DOI"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full rounded-md border border-line bg-surface py-1.5 pl-8 pr-2.5 text-xs text-fg placeholder:text-muted"
          />
        </div>
      )}

      {visible.length === 0 ? (
        p.view === "document" ? (
          <div className="px-4 py-10 text-center">
            <p className="text-sm text-muted">{p.hasActiveDoc ? "No sources attached to this document." : "Open a document to attach sources."}</p>
            {p.hasActiveDoc && <p className="mt-1 text-xs text-muted">Citing a source attaches it automatically. You can also attach one from the library.</p>}
            {p.hasActiveDoc && p.sources.length > 0 && (
              <button type="button" onClick={() => p.onViewChange("library")} className={`mt-3 h-8 px-3 ${outline}`}>Browse library</button>
            )}
          </div>
        ) : p.sources.length === 0 ? (
          <p className="px-4 py-12 text-center text-sm text-muted">No sources yet. Add a paper to start citing.</p>
        ) : (
          <p className="px-4 py-10 text-center text-sm text-muted">No sources match “{deferredQuery}”.</p>
        )
      ) : (
        <ul className="mt-3 space-y-2.5">{visible.map(row)}</ul>
      )}

      {p.view === "library" && list.length > limit && (
        <button type="button" onClick={() => setShown({ query: deferredQuery, count: limit + PAGE })} className={`mt-3 h-8 w-full ${outline}`}>
          Show {Math.min(PAGE, list.length - limit)} more ({list.length - limit} remaining)
        </button>
      )}

      {p.view === "library" && p.deleted.length > 0 && (
        <Collapsible title="Deleted sources" count={p.deleted.length} defaultOpen={!!p.highlightedId && p.deleted.some((s) => s.id === p.highlightedId)}>
          {p.deleted.map((s) => {
            const files = p.pdf.allFiles.filter((f) => f.sourceId === s.id);
            const impact = p.pdf.impactOf(s.id);
            const open = expandedDeleted.has(s.id);
            return (
              <div key={s.id} id={`source-${s.id}`} data-deleted-source={s.id} className={`rounded-md border bg-surface p-2.5 transition-colors ${p.highlightedId === s.id ? "border-accent" : "border-line"}`}>
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium text-muted">{s.title}</p>
                    <p className="text-[11px] text-muted">{[authorsLine(s), s.year].filter(Boolean).join(" · ")}</p>
                    {(files.length > 0 || impact.evidence > 0) && (
                      <p data-deleted-kept className="mt-1 text-[11px] leading-relaxed text-muted">
                        Kept: {[files.length > 0 ? `${plural(files.length, "PDF")} (${formatBytes(totalsOf(files).bytes)})` : "", impact.evidence > 0 ? plural(impact.evidence, "evidence record") : ""].filter(Boolean).join(", ")}. Restoring reconnects them.
                      </p>
                    )}
                  </div>
                  <IconButton label={`Restore ${s.title}`} onClick={() => p.onRestore(s.id)} className="h-6 w-6">
                    <RotateCcw size={13} />
                  </IconButton>
                </div>
                {files.length > 0 && (
                  <>
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => setExpandedDeleted((cur) => { const n = new Set(cur); if (n.has(s.id)) n.delete(s.id); else n.add(s.id); return n; })}
                      className="mt-1.5 rounded px-1 text-[11px] font-medium text-accent underline-offset-2 hover:underline"
                    >
                      {open ? "Hide PDFs" : "Manage PDFs"}
                    </button>
                    {open && (
                      <ul aria-label={`PDFs of ${s.title}`} className="mt-1.5 space-y-1.5">
                        {files.map((f) => <PdfRow key={f.id} file={f} onOpen={p.pdf.onOpen} onRemove={setPendingPdf} />)}
                      </ul>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </Collapsible>
      )}

      {p.view === "library" && p.pdf.status === "ready" && (p.pdf.allFiles.length > 0 || p.pdf.leftovers.length > 0) && (
        <section aria-label="PDF storage" data-pdf-storage className="mt-4 rounded-md border border-line p-2.5">
          <h3 className="text-[11px] font-medium uppercase tracking-wider text-muted">PDF storage</h3>
          <p data-pdf-storage-total className="mt-1 text-xs text-fg">{plural(p.pdf.allFiles.length, "PDF")} · {formatBytes(totalsOf(p.pdf.allFiles).bytes)} in this browser</p>
          <p className="text-[11px] text-muted">Nothing here is ever removed automatically.</p>
          {p.pdf.unattached.length > 0 && (
            <div data-pdf-unattached className="mt-2">
              <p className="text-[11px] text-amber-200">{plural(p.pdf.unattached.length, "PDF")} no longer {p.pdf.unattached.length === 1 ? "belongs" : "belong"} to any source in your library.</p>
              <ul aria-label="Unattached PDFs" className="mt-1.5 space-y-1.5">
                {p.pdf.unattached.map((f) => <PdfRow key={f.id} file={f} onOpen={p.pdf.onOpen} onRemove={setPendingPdf} />)}
              </ul>
            </div>
          )}
          {p.pdf.leftovers.length > 0 && (
            <div data-pdf-leftovers className="mt-2">
              <p className="text-[11px] text-amber-200">{plural(p.pdf.leftovers.length, "leftover item")} of PDF data {p.pdf.leftovers.length === 1 ? "has" : "have"} no file record.</p>
              <button type="button" onClick={() => setPendingClean(true)} className="mt-1 h-7 rounded-md border border-line px-2 text-[11px] font-medium text-fg hover:bg-elevated">Remove leftover data…</button>
            </div>
          )}
        </section>
      )}
      {pendingClean && (
        <ConfirmDialog
          title="Remove leftover PDF data?"
          description={`${plural(p.pdf.leftovers.length, "item")} of stored PDF bytes or text ${p.pdf.leftovers.length === 1 ? "has" : "have"} no matching file record, so nothing in Scholara can open ${p.pdf.leftovers.length === 1 ? "it" : "them"}. This permanently deletes ${p.pdf.leftovers.length === 1 ? "it" : "them"}. No PDF you can see in the library is affected.`}
          confirmLabel="Remove leftover data"
          onConfirm={async () => { setPendingClean(false); const ok = await p.pdf.onCleanLeftovers(); setPdfNotice(ok ? "Leftover PDF data removed." : "Leftover PDF data could not be removed."); }}
          onCancel={() => setPendingClean(false)}
        />
      )}
      {pdfNotice && <p role="status" className="mt-3 text-[11px] text-fg">{pdfNotice}</p>}
      {confirm}
      {removePdfDialog}
    </div>
  );
}

/** One PDF in a list outside the source's own page (deleted sources, unattached files). Open reads; Remove asks first. */
function PdfRow({ file, onOpen, onRemove }: { file: PdfFile; onOpen: (id: string) => void; onRemove: (f: PdfFile) => void }) {
  return (
    <li data-pdf-file={file.id} className="rounded-md border border-line/70 p-2">
      <p className="break-words text-xs font-medium text-fg">{file.filename}</p>
      <p className="text-[11px] text-muted">{file.pageCount} {file.pageCount === 1 ? "page" : "pages"} · {formatBytes(file.size)}</p>
      <div className="mt-1.5 flex gap-1.5">
        <button type="button" onClick={() => onOpen(file.id)} aria-label={`Open PDF ${file.filename}`} className="h-7 rounded-md border border-line px-2 text-[11px] font-medium text-fg hover:bg-elevated">Open</button>
        <button type="button" onClick={() => onRemove(file)} aria-label={`Remove PDF ${file.filename}`} className="h-7 rounded-md border border-line px-2 text-[11px] font-medium text-red-300 hover:bg-elevated">Remove…</button>
      </div>
    </li>
  );
}
