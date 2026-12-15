"use client";
import { TriangleAlert, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import IconButton from "@/components/ui/IconButton";
import SourceChooser from "@/components/research/SourceChooser";
import { EVIDENCE_TYPE_LABELS, EVIDENCE_TYPES, type EvidenceErrors, type EvidenceInput } from "@/lib/evidence";
import {
  emptyEvidenceForm, EVIDENCE_FIELD_ORDER, evidenceInputFromForm, EXCERPT_LABELS, formFromEvidence, isEvidenceFormDirty, isEvidenceType,
  type EvidenceFormValues,
} from "@/lib/evidence-form";
import { authorsLine } from "@/lib/sources";
import type { Evidence, Source } from "@/lib/types";

interface Props {
  mode: "add" | "edit";
  initial?: Evidence;
  /** Source to start with when adding (for example the one open in the Sources tab). */
  defaultSourceId?: string;
  /** Values to start with (text captured from a PDF). The form then counts as changed, so closing it asks before discarding them. */
  prefill?: Partial<EvidenceFormValues>;
  /** Where the evidence was captured, e.g. "Captured from “paper.pdf”, page 5". When set, the source cannot be changed while adding. */
  pdfNote?: string;
  /** Adding from a PDF keeps the PDF's source: changing it would break the link to the page. */
  lockSource?: boolean;
  /** Active sources the user can choose from. */
  sources: Source[];
  /** Every source record, deleted ones included, to describe the current source of an existing record. */
  lookup: (id: string) => Source | undefined;
  attachedIds: ReadonlySet<string>;
  /** Title of the open document, or null when none is open. Adding offers to link the evidence to it. */
  documentTitle: string | null;
  /** Returns validation errors, or null once saved. `relink` is true when an edit chose a different source. */
  onSubmit: (input: EvidenceInput, opts: { addToDocument: boolean; relink: boolean }) => EvidenceErrors | null;
  onClose: () => void;
}

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
const field = "w-full rounded-md border bg-surface px-2.5 py-1.5 text-sm text-fg placeholder:text-muted";
const label = "mb-1 block text-xs font-medium text-muted";

/** Modal form for capturing and editing evidence. The source stays visible, and unsaved text is never discarded silently. */
export default function EvidenceFormDialog({ mode, initial, defaultSourceId, prefill, pdfNote, lockSource, sources, lookup, attachedIds, documentTitle, onSubmit, onClose }: Props) {
  const [baseline] = useState<EvidenceFormValues>(() => (initial ? formFromEvidence(initial) : emptyEvidenceForm(defaultSourceId ?? "")));
  const [values, setValues] = useState<EvidenceFormValues>(() => ({ ...baseline, ...(prefill ?? {}) }));
  const [errors, setErrors] = useState<EvidenceErrors>({});
  // Evidence captured from a PDF is attached to a document only when the user chooses to.
  const [addToDoc, setAddToDoc] = useState(!pdfNote || mode === "edit");
  /** Whether the source picker is open. Adding starts with it open; editing keeps the source locked until the user asks to relink. */
  const [choosing, setChoosing] = useState(mode === "add" && !defaultSourceId);
  const [discard, setDiscard] = useState<(() => void) | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const dirty = isEvidenceFormDirty(values, baseline);

  const set = <K extends keyof EvidenceFormValues>(k: K, v: EvidenceFormValues[K]) => setValues((cur) => ({ ...cur, [k]: v }));
  const leave = () => {
    if (dirty) setDiscard(() => onClose);
    else onClose();
  };
  const leaveRef = useRef(leave);
  useEffect(() => {
    leaveRef.current = leave;
  });

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    (choosing ? dialogRef.current?.querySelector<HTMLElement>('input[role="combobox"]') : document.getElementById("ef-excerpt"))?.focus();
    const key = (e: KeyboardEvent) => {
      if (document.querySelector("[data-confirm-dialog]")) return;
      // Escape inside the source search only backs out of the search.
      if (e.key === "Escape" && !(e.target as HTMLElement | null)?.closest?.("[data-evidence-chooser]")) {
        e.stopPropagation();
        leaveRef.current();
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chosen = values.sourceId ? lookup(values.sourceId) : undefined;
  const sourceState = !values.sourceId ? "none" : !chosen ? "missing" : chosen.deletedAt !== undefined ? "deleted" : "ok";
  const relinking = mode === "edit" && !!initial && values.sourceId !== initial.sourceId;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const failed = onSubmit(evidenceInputFromForm(values), { addToDocument: addToDoc && !!documentTitle, relink: relinking });
    if (!failed) {
      onClose();
      return;
    }
    setErrors(failed);
    const first = EVIDENCE_FIELD_ORDER.find((k) => failed[k]);
    if (first === "source") { setChoosing(true); setTimeout(() => dialogRef.current?.querySelector<HTMLElement>('input[role="combobox"]')?.focus(), 0); }
    else if (first) document.getElementById(`ef-${first}`)?.focus();
  };

  const describe = (k: keyof EvidenceErrors) => (errors[k] ? { "aria-invalid": true as const, "aria-describedby": `ef-${k}-error` } : {});
  const border = (k: keyof EvidenceErrors) => (errors[k] ? "border-red-400/70" : "border-line");
  const errorText = (k: keyof EvidenceErrors) =>
    errors[k] ? <p id={`ef-${k}-error`} role="alert" className="mt-1 text-[11px] text-red-300">{errors[k]}</p> : null;
  const choosable = useMemo(() => sources, [sources]);

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-2 sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && !dirty && onClose()}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ef-heading"
        className="flex max-h-[calc(100dvh-1rem)] w-full max-w-[600px] flex-col rounded-xl border border-line bg-elevated shadow-2xl sm:max-h-[calc(100dvh-2rem)]"
      >
        <div className="flex items-center justify-between border-b border-line px-4 py-3.5 sm:px-5">
          <h2 id="ef-heading" className="text-sm font-semibold text-fg">{mode === "add" ? "Add evidence" : "Edit evidence"}</h2>
          <IconButton label="Close" onClick={leave} className="h-7 w-7"><X size={15} /></IconButton>
        </div>

        <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
            <div data-evidence-chooser>
              <span id="ef-source-label" className={label}>Source <span className="font-normal text-muted">(required)</span></span>
              {choosing ? (
                <div className={`rounded-md border p-2 ${border("source")}`}>
                  <SourceChooser
                    sources={choosable}
                    attachedIds={attachedIds}
                    selected={values.sourceId ? [values.sourceId] : []}
                    multiple={false}
                    autoFocus
                    label="Search sources for this evidence"
                    listMaxHeight={176}
                    onToggle={(id) => { set("sourceId", id); setChoosing(false); setErrors((c) => ({ ...c, source: undefined })); setTimeout(() => document.getElementById("ef-excerpt")?.focus(), 0); }}
                    onCommit={(id) => { if (id) { set("sourceId", id); setChoosing(false); setErrors((c) => ({ ...c, source: undefined })); setTimeout(() => document.getElementById("ef-excerpt")?.focus(), 0); } }}
                    onCancel={() => (values.sourceId ? setChoosing(false) : leave())}
                  />
                </div>
              ) : (
                <div id="ef-source" tabIndex={-1} data-source-line className={`flex flex-wrap items-start gap-2 rounded-md border bg-surface px-2.5 py-2 ${border("source")}`}>
                  <div className="min-w-0 flex-1">
                    {chosen ? (
                      <>
                        <p className="text-xs font-medium leading-snug text-fg">{chosen.title}</p>
                        <p className="text-[11px] text-muted">{[authorsLine(chosen), chosen.year].filter(Boolean).join(" · ") || "No author or year"}</p>
                      </>
                    ) : (
                      <p className="text-xs text-amber-200">Source not found (id {values.sourceId})</p>
                    )}
                    {sourceState === "deleted" && <p className="mt-1 flex items-center gap-1 text-[11px] text-amber-200"><TriangleAlert size={12} /> This source is deleted. It can be restored from the Sources tab.</p>}
                  </div>
                  {!(lockSource && mode === "add") && (
                    <button type="button" onClick={() => setChoosing(true)} className="h-7 shrink-0 rounded-md border border-line px-2 text-[11px] font-medium text-fg hover:bg-elevated">
                      {mode === "edit" ? "Relink to another source" : "Change source"}
                    </button>
                  )}
                </div>
              )}
              {relinking && (
                <p role="status" className="mt-1.5 text-[11px] leading-relaxed text-amber-200">
                  Saving will relink this evidence to the source above. It is currently attached to {initial && lookup(initial.sourceId)?.title ? `“${lookup(initial.sourceId)!.title}”` : "a source that is not in your library"}.
                </p>
              )}
              {pdfNote && <p data-evidence-pdf-note className="mt-1.5 text-[11px] leading-relaxed text-muted">{pdfNote}</p>}
              {errorText("source")}
            </div>

            <div>
              <label htmlFor="ef-type" className={label}>Type</label>
              <select id="ef-type" className={`${field} h-[34px] border-line`} value={values.type} onChange={(e) => isEvidenceType(e.target.value) && set("type", e.target.value)}>
                {EVIDENCE_TYPES.map((t) => <option key={t} value={t}>{EVIDENCE_TYPE_LABELS[t]}</option>)}
              </select>
            </div>

            <div>
              <label htmlFor="ef-excerpt" className={label}>{EXCERPT_LABELS[values.type]} <span className="font-normal text-muted">(required)</span></label>
              <textarea id="ef-excerpt" rows={5} className={`${field} resize-y ${border("excerpt")}`} value={values.excerpt} onChange={(e) => set("excerpt", e.target.value)} {...describe("excerpt")} />
              {errorText("excerpt")}
            </div>

            <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
              <div>
                <label htmlFor="ef-pages" className={label}>Page or pages</label>
                <input id="ef-pages" className={`${field} ${border("pages")}`} placeholder="12 or 12-14" value={values.pages} onChange={(e) => set("pages", e.target.value)} {...describe("pages")} />
                {pdfNote && <p className="mt-1 text-[11px] text-muted">This is the PDF page. Change it if the printed page number differs.</p>}
                {errorText("pages")}
              </div>
              <div>
                <label htmlFor="ef-section" className={label}>Section or heading</label>
                <input id="ef-section" className={`${field} ${border("section")}`} value={values.section} onChange={(e) => set("section", e.target.value)} {...describe("section")} />
                {errorText("section")}
              </div>
              <div className="min-[420px]:col-span-2">
                <label htmlFor="ef-location" className={label}>URL or other location</label>
                <input id="ef-location" className={`${field} ${border("location")}`} placeholder="https://… or Figure 3, 12:40" value={values.location} onChange={(e) => set("location", e.target.value)} {...describe("location")} />
                {errorText("location")}
              </div>
            </div>

            <div>
              <label htmlFor="ef-notes" className={label}>Your notes or interpretation</label>
              <textarea id="ef-notes" rows={3} className={`${field} resize-y ${border("notes")}`} value={values.notes} onChange={(e) => set("notes", e.target.value)} {...describe("notes")} />
              {errorText("notes")}
            </div>

            <div>
              <label htmlFor="ef-tags" className={label}>Tags <span className="font-normal text-muted">(separate with commas)</span></label>
              <input id="ef-tags" className={`${field} ${border("tags")}`} placeholder="memory, sleep" value={values.tags} onChange={(e) => set("tags", e.target.value)} {...describe("tags")} />
              {errorText("tags")}
            </div>

            {mode === "add" && documentTitle && (
              <label className="flex items-start gap-2 text-xs text-fg">
                <input type="checkbox" className="mt-0.5" checked={addToDoc} onChange={(e) => setAddToDoc(e.target.checked)} />
                <span>Add to “{documentTitle}”</span>
              </label>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-4 py-3 sm:px-5">
            <button type="button" onClick={leave} className="h-8 rounded-md border border-line px-3 text-xs font-medium text-fg hover:bg-surface">Cancel</button>
            <button type="submit" className="h-8 rounded-md bg-accent-strong px-3.5 text-xs font-medium text-accent-ink hover:bg-accent-strong/90">{mode === "add" ? "Save evidence" : relinking ? "Save and relink" : "Save changes"}</button>
          </div>
        </form>
      </div>
      {discard && (
        <ConfirmDialog
          title="Discard unsaved changes?"
          description={mode === "add" ? "This evidence has not been saved yet. If you close the form now, what you have entered will be lost." : "You have unsaved changes to this evidence. If you close the form now they will be lost."}
          confirmLabel="Discard changes"
          cancelLabel="Keep editing"
          onConfirm={discard}
          onCancel={() => setDiscard(null)}
        />
      )}
    </div>,
    document.body,
  );
}
