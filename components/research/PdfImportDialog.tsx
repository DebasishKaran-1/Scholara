"use client";
import { CheckCircle2, FileText, TriangleAlert, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import IconButton from "@/components/ui/IconButton";
import SourceChooser from "@/components/research/SourceChooser";
import type { PdfLibraryStatus } from "@/components/research/usePdfLibrary";
import { formatBytes, MAX_PDF_LABEL, titleFromFilename } from "@/lib/pdf-files";
import type { ImportOutcome } from "@/lib/pdf-import";
import { authorsLine, parseAuthorName, SOURCE_TYPES, type SourceErrors, type SourceInput } from "@/lib/sources";
import { TYPE_LABELS } from "@/lib/source-form";
import type { PdfFile, Source, SourceType } from "@/lib/types";

export type ImportTarget = { kind: "existing"; sourceId: string } | { kind: "new"; input: SourceInput };
export type ImportResult = ImportOutcome | { ok: false; reason: "source"; message: string; errors: SourceErrors };

interface Props {
  /** Active (not deleted) sources. */
  sources: Source[];
  attachedIds: ReadonlySet<string>;
  /** Start with this source chosen (importing from a source's page). */
  presetSourceId?: string;
  libraryStatus: PdfLibraryStatus;
  libraryProblem: string | null;
  onImport: (file: File, target: ImportTarget) => Promise<ImportResult>;
  /** Opens an already-imported file (the duplicate case, or after a successful import). */
  onOpenPdf: (fileId: string) => void;
  onClose: () => void;
}

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
const field = "w-full rounded-md border bg-surface px-2.5 py-1.5 text-sm text-fg placeholder:text-muted";
const label = "mb-1 block text-xs font-medium text-muted";

type Done = { file: PdfFile; sourceTitle: string };

/** Modal for importing one PDF: choose the file, attach it to an existing source or create one, then import. */
export default function PdfImportDialog({ sources, attachedIds, presetSourceId, libraryStatus, libraryProblem, onImport, onOpenPdf, onClose }: Props) {
  const uid = useId();
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<"existing" | "new">(presetSourceId || sources.length > 0 ? "existing" : "new");
  const [sourceId, setSourceId] = useState(presetSourceId ?? "");
  const [choosing, setChoosing] = useState(!presetSourceId && sources.length > 0);
  const [title, setTitle] = useState("");
  const [authors, setAuthors] = useState("");
  const [year, setYear] = useState("");
  const [type, setType] = useState<SourceType>("journal-article");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ message: string; existing?: PdfFile; field?: string } | null>(null);
  const [errors, setErrors] = useState<SourceErrors>({});
  const [done, setDone] = useState<Done | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const closeRef = useRef(onClose);
  const busyRef = useRef(busy);
  useEffect(() => {
    closeRef.current = onClose;
    busyRef.current = busy;
  });

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    fileInput.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (document.querySelector("[data-confirm-dialog]")) return;
      // Escape inside the source search only backs out of the search.
      if (e.key === "Escape" && !(e.target as HTMLElement | null)?.closest?.("[data-pdf-chooser]")) {
        e.stopPropagation();
        if (!busyRef.current) closeRef.current();
      }
      if (e.key !== "Tab" || !dialogRef.current) return;
      const items = [...dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (items.length === 0) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      if (previous && document.contains(previous)) previous.focus();
    };
  }, []);

  const chosen = sources.find((s) => s.id === sourceId);
  const unavailable = libraryStatus === "unavailable";
  const ready = libraryStatus === "ready";

  const pick = (f: File | undefined) => {
    setProblem(null);
    setFile(f ?? null);
    // A new source starts with a title taken from the file name, which the user can change.
    if (f && !title) setTitle(titleFromFilename(f.name));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setProblem(null);
    setErrors({});
    if (!file) return setProblem({ message: "Choose a PDF file first.", field: "file" });
    let target: ImportTarget;
    if (mode === "existing") {
      if (!chosen) return setProblem({ message: "Choose the source this PDF belongs to, or create a new source.", field: "source" });
      target = { kind: "existing", sourceId: chosen.id };
    } else {
      const parsed = authors.split(/\n|;/).map(parseAuthorName).filter((a): a is NonNullable<typeof a> => !!a);
      const n = year.trim() ? Number(year.trim()) : null;
      target = { kind: "new", input: { type, title, authors: parsed, year: n !== null && Number.isFinite(n) ? n : year.trim() ? NaN : null } };
    }
    setBusy(true);
    try {
      const out = await onImport(file, target);
      if (out.ok) {
        const title = target.kind === "existing" ? chosen!.title : target.input.title.trim();
        setDone({ file: out.file, sourceTitle: title });
      } else if (out.reason === "source") {
        setErrors(out.errors);
        setProblem({ message: "Check the new source's details.", field: Object.keys(out.errors)[0] === "title" ? "title" : undefined });
      } else {
        setProblem({ message: out.message, existing: out.reason === "duplicate" ? out.existing : undefined });
      }
    } catch {
      setProblem({ message: "Something went wrong while importing. Nothing was changed." });
    } finally {
      setBusy(false);
    }
  };

  const existingTitle = useMemo(() => problem?.existing && sources.find((s) => s.id === problem.existing!.sourceId)?.title, [problem, sources]);

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-2 sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={`${uid}-h`} className="flex max-h-[calc(100dvh-1rem)] w-full max-w-[560px] flex-col rounded-xl border border-line bg-elevated shadow-2xl sm:max-h-[calc(100dvh-2rem)]">
        <div className="flex items-center justify-between border-b border-line px-4 py-3.5 sm:px-5">
          <h2 id={`${uid}-h`} className="text-sm font-semibold text-fg">Import PDF</h2>
          <IconButton label="Close" onClick={onClose} disabled={busy} className="h-7 w-7"><X size={15} /></IconButton>
        </div>

        {done ? (
          <div className="space-y-4 px-4 py-5 sm:px-5" data-pdf-import-done>
            <p role="status" className="flex items-start gap-2 text-sm text-fg">
              <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-accent" />
              <span>Imported “{done.file.filename}” ({done.file.pageCount} {done.file.pageCount === 1 ? "page" : "pages"}, {formatBytes(done.file.size)}) for “{done.sourceTitle}”. The text is read in the background.</span>
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={onClose} className="h-8 rounded-md border border-line px-3 text-xs font-medium text-fg hover:bg-surface">Done</button>
              <button type="button" onClick={() => { onOpenPdf(done.file.id); onClose(); }} className="h-8 rounded-md bg-accent-strong px-3.5 text-xs font-medium text-accent-ink hover:bg-accent-strong/90">Open PDF</button>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
              {unavailable && (
                <p role="alert" data-pdf-unavailable className="flex items-start gap-1.5 rounded-md border border-amber-400/40 bg-amber-400/5 p-2.5 text-xs text-amber-200">
                  <TriangleAlert size={14} className="mt-0.5 shrink-0" /> {libraryProblem ?? "PDF storage is not available in this browser."} PDFs cannot be imported here.
                </p>
              )}

              <div>
                <label htmlFor={`${uid}-file`} className={label}>PDF file <span className="font-normal text-muted">(up to {MAX_PDF_LABEL})</span></label>
                <input
                  ref={fileInput}
                  id={`${uid}-file`}
                  type="file"
                  accept="application/pdf,.pdf"
                  disabled={busy || unavailable}
                  onChange={(e) => pick(e.target.files?.[0])}
                  className={`${field} border-line file:mr-3 file:rounded file:border-0 file:bg-accent-soft file:px-2 file:py-1 file:text-xs file:font-medium file:text-fg`}
                />
                {file ? (
                  <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted" data-pdf-chosen><FileText size={12} /> {file.name} · {formatBytes(file.size)}</p>
                ) : (
                  <p className="mt-1.5 text-[11px] text-muted">The file is stored in this browser only. Nothing is uploaded.</p>
                )}
              </div>

              <div data-pdf-chooser>
                <span className={label}>Belongs to</span>
                <div role="group" aria-label="Source for this PDF" className="mb-2 grid grid-cols-2 gap-1 rounded-md border border-line p-0.5">
                  {(["existing", "new"] as const).map((m) => (
                    <button key={m} type="button" aria-pressed={mode === m} disabled={busy || (m === "existing" && sources.length === 0)} onClick={() => { setMode(m); setProblem(null); }}
                      className={`h-7 rounded px-2 text-xs font-medium transition-colors disabled:opacity-40 ${mode === m ? "bg-accent-soft text-fg" : "text-muted hover:text-fg"}`}>
                      {m === "existing" ? "Existing source" : "New source"}
                    </button>
                  ))}
                </div>
                {mode === "existing" ? (
                  choosing || !chosen ? (
                    <div className="rounded-md border border-line p-2">
                      <SourceChooser
                        sources={sources}
                        attachedIds={attachedIds}
                        selected={sourceId ? [sourceId] : []}
                        multiple={false}
                        label="Search sources for this PDF"
                        listMaxHeight={160}
                        onToggle={(id) => { setSourceId(id); setChoosing(false); setProblem(null); }}
                        onCommit={(id) => { if (id) { setSourceId(id); setChoosing(false); setProblem(null); } }}
                        onCancel={() => (chosen ? setChoosing(false) : onClose())}
                      />
                    </div>
                  ) : (
                    <div data-pdf-source-line className="flex flex-wrap items-start gap-2 rounded-md border border-line bg-surface px-2.5 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-medium leading-snug text-fg">{chosen.title}</p>
                        <p className="text-[11px] text-muted">{[authorsLine(chosen), chosen.year].filter(Boolean).join(" · ") || "No author or year"}</p>
                      </div>
                      <button type="button" onClick={() => setChoosing(true)} disabled={busy} className="h-7 shrink-0 rounded-md border border-line px-2 text-[11px] font-medium text-fg hover:bg-elevated">Change source</button>
                    </div>
                  )
                ) : (
                  <div className="space-y-3 rounded-md border border-line p-3">
                    <div>
                      <label htmlFor={`${uid}-title`} className={label}>Title <span className="font-normal text-muted">(required)</span></label>
                      <input id={`${uid}-title`} className={`${field} ${errors.title ? "border-red-400/70" : "border-line"}`} value={title} onChange={(e) => setTitle(e.target.value)} aria-invalid={!!errors.title || undefined} />
                      {errors.title && <p role="alert" className="mt-1 text-[11px] text-red-300">{errors.title}</p>}
                    </div>
                    <div>
                      <label htmlFor={`${uid}-authors`} className={label}>Authors <span className="font-normal text-muted">(one per line)</span></label>
                      <textarea id={`${uid}-authors`} rows={2} className={`${field} resize-y border-line`} placeholder={"Ada Lovelace\nAlan Turing"} value={authors} onChange={(e) => setAuthors(e.target.value)} />
                      {errors.authors && <p role="alert" className="mt-1 text-[11px] text-red-300">{errors.authors}</p>}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor={`${uid}-year`} className={label}>Year</label>
                        <input id={`${uid}-year`} inputMode="numeric" className={`${field} ${errors.year ? "border-red-400/70" : "border-line"}`} value={year} onChange={(e) => setYear(e.target.value)} aria-invalid={!!errors.year || undefined} />
                        {errors.year && <p role="alert" className="mt-1 text-[11px] text-red-300">{errors.year}</p>}
                      </div>
                      <div>
                        <label htmlFor={`${uid}-type`} className={label}>Type</label>
                        <select id={`${uid}-type`} className={`${field} h-[34px] border-line`} value={type} onChange={(e) => setType(e.target.value as SourceType)}>
                          {SOURCE_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
                        </select>
                      </div>
                    </div>
                    <p className="text-[11px] text-muted">You can add the journal, DOI and other details later by editing the source.</p>
                  </div>
                )}
              </div>

              {problem && (
                <div role="alert" data-pdf-import-error className="rounded-md border border-red-400/40 bg-red-400/5 p-2.5 text-xs text-red-200">
                  <p>{problem.message}</p>
                  {problem.existing && (
                    <p className="mt-1 text-muted">
                      It belongs to {existingTitle ? `“${existingTitle}”` : "another source"}.{" "}
                      <button type="button" className="rounded px-1 font-medium text-accent underline-offset-2 hover:underline" onClick={() => { onOpenPdf(problem.existing!.id); onClose(); }}>Open the existing PDF</button>
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-4 py-3 sm:px-5">
              <button type="button" onClick={onClose} disabled={busy} className="h-8 rounded-md border border-line px-3 text-xs font-medium text-fg hover:bg-surface disabled:opacity-50">Cancel</button>
              <button type="submit" disabled={busy || unavailable || !ready} className="h-8 rounded-md bg-accent-strong px-3.5 text-xs font-medium text-accent-ink hover:bg-accent-strong/90 disabled:opacity-50">
                {busy ? "Importing…" : "Import PDF"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body,
  );
}
