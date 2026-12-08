"use client";
import { ArrowLeft, ExternalLink, FileText, Paperclip, Pencil, Trash2, Upload } from "lucide-react";
import { useEffect, useRef } from "react";
import { TYPE_LABELS } from "@/lib/source-form";
import { sourceBadge } from "@/lib/sources";
import { EXTRACTION_LABELS, formatBytes } from "@/lib/pdf-files";
import type { PdfLibraryStatus } from "@/components/research/usePdfLibrary";
import type { PdfFile, Source } from "@/lib/types";

export interface UsedIn {
  documentId: string;
  title: string;
  project: string;
  citations: number;
}

export interface SourcePdfProps {
  status: PdfLibraryStatus;
  files: PdfFile[];
  progress: Record<string, { done: number; total: number }>;
  /** How many evidence records were captured from each file. */
  evidenceCount: (fileId: string) => number;
  onImport: () => void;
  onOpen: (fileId: string) => void;
  onRemove: (file: PdfFile) => void;
  onRetry: (fileId: string) => void;
}

interface Props {
  source: Source;
  pdf: SourcePdfProps;
  backLabel: string;
  usedIn: UsedIn[];
  /** Null when no document is open, so attaching is not possible. */
  attachedHere: boolean | null;
  citesHere: number;
  /** Set after a refused detach. */
  notice: string | null;
  onBack: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onToggleAttach: () => void;
}

const when = (t: number) => new Date(t).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
const btn = "inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-line px-3 text-xs font-medium text-fg transition-colors hover:bg-elevated";

/** Full metadata for one source, where it is used, and its actions. */
export default function SourceDetail({ source: s, pdf, backLabel, usedIn, attachedHere, citesHere, notice, onBack, onEdit, onDelete, onToggleAttach }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), [s.id]);

  const rows: [string, string | undefined][] = [
    ["Type", TYPE_LABELS[s.type]],
    ["Year", s.year !== undefined ? String(s.year) : undefined],
    ["Published in", s.containerTitle],
    ["Volume", s.volume],
    ["Issue", s.issue],
    ["Pages", s.pages],
    ["Total pages", s.pageCount !== undefined ? String(s.pageCount) : undefined],
    ["Publisher", s.publisher],
  ];
  const blocked = attachedHere === true && citesHere > 0;

  return (
    <div className="p-3">
      <button type="button" onClick={onBack} className="mb-3 inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 text-xs font-medium text-muted hover:bg-elevated hover:text-fg">
        <ArrowLeft size={14} /> {backLabel}
      </button>

      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 rounded bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent">{sourceBadge(s.id)}</span>
        <h2 ref={heading} tabIndex={-1} className="min-w-0 flex-1 text-[15px] font-semibold leading-snug text-fg outline-none" style={{ outline: "none" }}>
          {s.title}
        </h2>
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={onEdit} className={btn}><Pencil size={13} /> Edit</button>
        {attachedHere !== null && (
          <button
            type="button"
            onClick={onToggleAttach}
            aria-disabled={blocked || undefined}
            title={blocked ? `Cited ${citesHere} time${citesHere === 1 ? "" : "s"} in this document` : undefined}
            className={`${btn} ${blocked ? "opacity-60" : ""}`}
          >
            <Paperclip size={13} className={attachedHere ? "text-accent" : ""} />
            {attachedHere ? "Detach from this document" : "Attach to this document"}
          </button>
        )}
        <button type="button" onClick={onDelete} className={btn}><Trash2 size={13} /> Delete</button>
      </div>
      {notice && <p role="alert" className="mt-2 text-[11px] leading-relaxed text-amber-200">{notice}</p>}

      <section aria-label="Authors" className="mt-5">
        <h3 className="text-[11px] font-medium uppercase tracking-wider text-muted">Authors</h3>
        {s.authors.length === 0 ? (
          <p className="mt-1 text-xs text-muted">No authors recorded.</p>
        ) : (
          <ol className="mt-1.5 space-y-0.5">
            {s.authors.map((a, i) => (
              <li key={i} className="text-xs text-fg">
                <span className="mr-1.5 text-muted">{i + 1}.</span>
                {a.given ? `${a.given} ${a.family}` : a.family}
              </li>
            ))}
          </ol>
        )}
      </section>

      <dl className="mt-5 grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-1.5 text-xs">
        {rows.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="min-w-0 break-words text-fg">{v}</dd>
          </div>
        ))}
        {s.doi && (
          <div className="contents">
            <dt className="text-muted">DOI</dt>
            <dd className="min-w-0 break-all">
              <a href={`https://doi.org/${s.doi}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent underline-offset-2 hover:underline">
                {s.doi} <ExternalLink size={11} aria-hidden />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            </dd>
          </div>
        )}
        {s.url && (
          <div className="contents">
            <dt className="text-muted">URL</dt>
            <dd className="min-w-0 break-all">
              <a href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent underline-offset-2 hover:underline">
                {s.url} <ExternalLink size={11} aria-hidden />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            </dd>
          </div>
        )}
      </dl>

      {s.abstract && (
        <section aria-label="Abstract" className="mt-5">
          <h3 className="text-[11px] font-medium uppercase tracking-wider text-muted">Abstract</h3>
          <p className="mt-1.5 text-xs leading-relaxed text-fg/90">{s.abstract}</p>
        </section>
      )}

      <section aria-label="PDF files" data-source-pdfs className="mt-5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[11px] font-medium uppercase tracking-wider text-muted">PDF files</h3>
          <button type="button" onClick={pdf.onImport} disabled={pdf.status === "unavailable"} className="inline-flex h-7 items-center gap-1 rounded-md border border-line px-2 text-[11px] font-medium text-fg hover:bg-elevated disabled:opacity-40">
            <Upload size={12} /> Import PDF
          </button>
        </div>
        {pdf.status === "unavailable" ? (
          <p className="mt-1.5 text-xs text-amber-200">PDF storage is not available in this browser.</p>
        ) : pdf.status === "loading" ? (
          <p className="mt-1.5 text-xs text-muted">Loading PDFs…</p>
        ) : pdf.files.length === 0 ? (
          <p className="mt-1.5 text-xs text-muted">No PDF attached. A source does not need one.</p>
        ) : (
          <ul className="mt-1.5 space-y-2">
            {pdf.files.map((f) => {
              const n = pdf.evidenceCount(f.id);
              const p = pdf.progress[f.id];
              return (
                <li key={f.id} data-pdf-file={f.id} className="rounded-md border border-line p-2.5">
                  <div className="flex items-start gap-2">
                    <FileText size={14} className="mt-0.5 shrink-0 text-muted" />
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-xs font-medium text-fg">{f.filename}</p>
                      <p className="text-[11px] text-muted">{f.pageCount} {f.pageCount === 1 ? "page" : "pages"} · {formatBytes(f.size)} · imported {when(f.importedAt)}</p>
                      <p data-pdf-status={f.extraction.status} className={`text-[11px] ${f.extraction.status === "failed" || f.extraction.status === "no-text" ? "text-amber-200" : "text-muted"}`}>
                        {EXTRACTION_LABELS[f.extraction.status]}{f.extraction.status === "extracting" && p ? ` (${p.done}/${p.total})` : ""}
                        {f.extraction.status === "done" && f.extraction.pagesWithText !== undefined && f.extraction.pagesWithText < f.pageCount ? ` on ${f.extraction.pagesWithText} of ${f.pageCount} pages` : ""}
                      </p>
                      {f.extraction.error && f.extraction.status !== "extracting" && <p className="text-[11px] text-amber-200">{f.extraction.error}</p>}
                      {n > 0 && <p className="text-[11px] text-muted">{n} evidence {n === 1 ? "record" : "records"} captured</p>}
                    </div>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <button type="button" onClick={() => pdf.onOpen(f.id)} className={btn.replace("h-8", "h-7").replace("px-3", "px-2")} aria-label={`Open PDF ${f.filename}`}>Open</button>
                    {f.extraction.status === "failed" && <button type="button" onClick={() => pdf.onRetry(f.id)} className={btn.replace("h-8", "h-7").replace("px-3", "px-2")} aria-label={`Read the text of ${f.filename} again`}>Read text again</button>}
                    <button type="button" onClick={() => pdf.onRemove(f)} className={`${btn.replace("h-8", "h-7").replace("px-3", "px-2")} text-red-300`} aria-label={`Remove PDF ${f.filename}`}>Remove</button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-label="Used in" className="mt-5">
        <h3 className="text-[11px] font-medium uppercase tracking-wider text-muted">Used in</h3>
        {usedIn.length === 0 ? (
          <p className="mt-1.5 text-xs text-muted">Not attached to any document.</p>
        ) : (
          <ul className="mt-1.5 space-y-1">
            {usedIn.map((d) => (
              <li key={d.documentId} className="flex items-baseline justify-between gap-2 text-xs">
                <span className="min-w-0 truncate text-fg">{d.title} <span className="text-muted">· {d.project}</span></span>
                <span className="shrink-0 text-muted">{d.citations === 0 ? "attached" : `cited ${d.citations}×`}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="mt-5 border-t border-line pt-3 text-[11px] text-muted">Added {when(s.createdAt)} · Updated {when(s.updatedAt)}</p>
    </div>
  );
}
