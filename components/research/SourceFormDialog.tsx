"use client";
import { ChevronDown, ChevronUp, Plus, TriangleAlert, X } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import IconButton from "@/components/ui/IconButton";
import {
  emptyForm, formFromSource, isDirty, moveAuthor, toInput, TYPE_LABELS, visibleFields,
  type FormValues, type OptionalField,
} from "@/lib/source-form";
import { authorsLine, findDuplicates, SOURCE_TYPES, type SourceErrorField, type SourceErrors, type SourceInput } from "@/lib/sources";
import type { Source, SourceType } from "@/lib/types";

interface Props {
  mode: "add" | "edit";
  /** The source being edited. */
  initial?: Source;
  /** Used by the mocked upload to pre-fill the title. */
  prefillTitle?: string;
  /** The whole library, deleted sources included, for duplicate detection. */
  sources: Source[];
  /** Returns validation errors, or null once the source has been saved. */
  onSubmit: (input: SourceInput) => SourceErrors | null;
  onRestore: (id: string) => void;
  onOpenExisting: (id: string) => void;
  onClose: () => void;
}

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
const field = "w-full rounded-md border bg-surface px-2.5 py-1.5 text-sm text-fg placeholder:text-muted";
const label = "mb-1 block text-xs font-medium text-muted";

/** Modal form for adding and editing a source. Structured authors, per-field validation, duplicate warning. */
export default function SourceFormDialog({ mode, initial, prefillTitle, sources, onSubmit, onRestore, onOpenExisting, onClose }: Props) {
  const [baseline] = useState<FormValues>(() => (initial ? formFromSource(initial) : { ...emptyForm(), title: prefillTitle ?? "" }));
  const [values, setValues] = useState<FormValues>(baseline);
  const [errors, setErrors] = useState<SourceErrors>({});
  const [announce, setAnnounce] = useState("");
  /** What to do once the user agrees to discard their changes. Null when no confirmation is showing. */
  const [discard, setDiscard] = useState<(() => void) | null>(null);
  const focusAt = useRef<{ row: number; target: "given" | "up" | "down" } | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const dirty = isDirty(values, baseline);

  const set = <K extends keyof FormValues>(k: K, v: FormValues[K]) => setValues((cur) => ({ ...cur, [k]: v }));

  // Every way of dismissing the form (Escape, the close button, Cancel) goes through here, so a form
  // with unsaved changes is never discarded silently. Clicking the backdrop is ignored while dirty.
  const leave = (then?: () => void) => {
    const go = () => {
      then?.();
      onClose();
    };
    if (dirty) setDiscard(() => go);
    else go();
  };
  const requestClose = () => leave();

  // The setup effect below runs once; reading the latest handler through a ref keeps it from
  // re-running (and stealing focus back to the title) each time the parent re-renders.
  const requestCloseRef = useRef(requestClose);
  useEffect(() => {
    requestCloseRef.current = requestClose;
  });

  // Focus the title on open, trap Tab inside the dialog, close on Escape, and restore focus afterwards.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    document.getElementById("sf-title")?.focus();
    const key = (e: KeyboardEvent) => {
      // A confirmation opened above the form owns the keyboard until it closes.
      if (document.querySelector("[data-confirm-dialog]")) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        requestCloseRef.current();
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

  // Move focus to a specific author control after adding, moving or removing a row.
  useEffect(() => {
    const want = focusAt.current;
    if (!want) return;
    focusAt.current = null;
    document.getElementById(`sf-author-${want.row}-${want.target}`)?.focus();
  });

  // Duplicate check: DOI first, then normalised title plus year. Only reports; saving is always possible.
  const deferred = useDeferredValue(values);
  const duplicates = useMemo(() => {
    const unchanged = initial && deferred.title === baseline.title && deferred.year === baseline.year && deferred.doi === baseline.doi;
    if (unchanged) return [];
    const year = deferred.year.trim() === "" ? undefined : Number(deferred.year);
    return findDuplicates(sources, { title: deferred.title, year: Number.isInteger(year) ? year : undefined, doi: deferred.doi }, { excludeId: initial?.id, includeDeleted: true });
  }, [sources, deferred.title, deferred.year, deferred.doi, initial, baseline]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const failed = onSubmit(toInput(values));
    if (!failed) {
      onClose();
      return;
    }
    setErrors(failed);
    const order: SourceErrorField[] = ["title", "authors", "year", "doi", "url", "pageCount", "abstract"];
    const first = order.find((k) => failed[k]);
    if (first === "authors") {
      const row = Math.max(0, values.authors.findIndex((a) => !a.family.trim() && a.given.trim()));
      document.getElementById(`sf-author-${row}-family`)?.focus();
    } else if (first) document.getElementById(`sf-${first}`)?.focus();
  };

  const optionalRows = visibleFields(values);
  const err = (k: SourceErrorField) => errors[k];
  const describe = (k: SourceErrorField) => (err(k) ? { "aria-invalid": true as const, "aria-describedby": `sf-${k}-error` } : {});
  const border = (k: SourceErrorField) => (err(k) ? "border-red-400/70" : "border-line");
  const errorText = (k: SourceErrorField) =>
    err(k) ? <p id={`sf-${k}-error`} role="alert" className="mt-1 text-[11px] text-red-300">{err(k)}</p> : null;

  const updateAuthor = (i: number, part: "given" | "family", v: string) =>
    set("authors", values.authors.map((a, idx) => (idx === i ? { ...a, [part]: v } : a)));

  const move = (i: number, dir: -1 | 1) => {
    const next = moveAuthor(values.authors, i, dir);
    if (next === values.authors) return;
    set("authors", next);
    setAnnounce(`Author moved to position ${i + dir + 1} of ${values.authors.length}.`);
    const row = i + dir;
    // The arrow that was just used is disabled at either end of the list, so focus the other one.
    const target = dir === -1 ? (row === 0 ? "down" : "up") : row === values.authors.length - 1 ? "up" : "down";
    focusAt.current = { row, target };
  };

  const removeAuthor = (i: number) => {
    if (values.authors.length === 1) {
      set("authors", [{ given: "", family: "" }]);
      focusAt.current = { row: 0, target: "given" };
    } else {
      set("authors", values.authors.filter((_, idx) => idx !== i));
      focusAt.current = { row: Math.min(i, values.authors.length - 2), target: "given" };
    }
    setAnnounce("Author removed.");
  };

  const heading = mode === "add" ? "Add source" : "Edit source";
  const hasDuplicates = duplicates.length > 0;
  const submitLabel = mode === "add" ? (hasDuplicates ? "Add anyway" : "Add source") : hasDuplicates ? "Save anyway" : "Save changes";

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-2 sm:p-4"
      onMouseDown={(e) => e.target === e.currentTarget && !dirty && onClose()}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="sf-heading"
        className="flex max-h-[calc(100dvh-1rem)] w-full max-w-[600px] sm:max-h-[calc(100dvh-2rem)] flex-col rounded-xl border border-line bg-elevated shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-line px-4 py-3.5 sm:px-5">
          <h2 id="sf-heading" className="text-sm font-semibold text-fg">{heading}</h2>
          <IconButton label="Close" onClick={requestClose} className="h-7 w-7"><X size={15} /></IconButton>
        </div>

        <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_9rem]">
              <div>
                <label htmlFor="sf-title" className={label}>Title <span className="font-normal text-muted">(required)</span></label>
                <input id="sf-title" className={`${field} ${border("title")}`} value={values.title} onChange={(e) => set("title", e.target.value)} {...describe("title")} />
                {errorText("title")}
              </div>
              <div>
                <label htmlFor="sf-type" className={label}>Type</label>
                <select id="sf-type" className={`${field} h-[34px] border-line`} value={values.type} onChange={(e) => set("type", e.target.value as SourceType)}>
                  {SOURCE_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
                </select>
              </div>
            </div>

            {hasDuplicates && (
              <div role="status" className="rounded-lg border border-amber-400/40 bg-amber-400/5 p-3">
                <p className="flex items-center gap-1.5 text-xs font-medium text-amber-200">
                  <TriangleAlert size={14} /> This may duplicate an existing source
                </p>
                <p className="mt-1 text-[11px] text-muted">You can still save it if this is a separate record.</p>
                <ul className="mt-2 space-y-1.5">
                  {duplicates.map(({ source, reason }) => (
                    <li key={source.id} className="flex flex-wrap items-start gap-2 rounded-md border border-line bg-surface p-2">
                      <div className="min-w-0 flex-1 basis-40 break-words">
                        <p className="text-xs font-medium text-fg">{source.title}</p>
                        <p className="text-[11px] text-muted">
                          {[authorsLine(source), source.year].filter(Boolean).join(" · ")} · {reason === "doi" ? "Same DOI" : "Same title and year"}
                          {source.deletedAt !== undefined && " · Deleted"}
                        </p>
                      </div>
                      {source.deletedAt !== undefined ? (
                        <button type="button" onClick={() => leave(() => onRestore(source.id))} className="h-6 shrink-0 rounded px-2 text-[11px] font-medium text-accent hover:bg-accent-soft">
                          Restore it
                        </button>
                      ) : (
                        <button type="button" onClick={() => leave(() => onOpenExisting(source.id))} className="h-6 shrink-0 rounded px-2 text-[11px] font-medium text-accent hover:bg-accent-soft">
                          Open it
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <fieldset>
              <legend className={label}>Authors <span className="font-normal text-muted">(in order of authorship)</span></legend>
              <ul className="space-y-2">
                {values.authors.map((a, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-1.5">
                    <span aria-hidden className="w-4 shrink-0 text-center text-[11px] text-muted">{i + 1}</span>
                    <input
                      id={`sf-author-${i}-given`}
                      aria-label={`Author ${i + 1} given name`}
                      placeholder="Given name"
                      className={`${field} min-w-0 flex-1 basis-28 border-line`}
                      value={a.given}
                      onChange={(e) => updateAuthor(i, "given", e.target.value)}
                    />
                    <input
                      id={`sf-author-${i}-family`}
                      aria-label={`Author ${i + 1} family name`}
                      placeholder="Family name"
                      className={`${field} min-w-0 flex-1 basis-28 ${errors.authors && !a.family.trim() && a.given.trim() ? "border-red-400/70" : "border-line"}`}
                      value={a.family}
                      onChange={(e) => updateAuthor(i, "family", e.target.value)}
                      aria-invalid={errors.authors && !a.family.trim() && a.given.trim() ? true : undefined}
                      aria-describedby={errors.authors ? "sf-authors-error" : undefined}
                    />
                    <div className="ml-auto flex items-center gap-1.5">
                    <IconButton id={`sf-author-${i}-up`} label={`Move author ${i + 1} up`} onClick={() => move(i, -1)} disabled={i === 0} className="h-7 w-7">
                      <ChevronUp size={14} />
                    </IconButton>
                    <IconButton id={`sf-author-${i}-down`} label={`Move author ${i + 1} down`} onClick={() => move(i, 1)} disabled={i === values.authors.length - 1} className="h-7 w-7">
                      <ChevronDown size={14} />
                    </IconButton>
                    <IconButton id={`sf-author-${i}-remove`} label={`Remove author ${i + 1}`} onClick={() => removeAuthor(i)} className="h-7 w-7">
                      <X size={14} />
                    </IconButton>
                    </div>
                  </li>
                ))}
              </ul>
              {errorText("authors")}
              <button
                type="button"
                onClick={() => {
                  set("authors", [...values.authors, { given: "", family: "" }]);
                  focusAt.current = { row: values.authors.length, target: "given" };
                }}
                className="mt-2 inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-accent hover:bg-accent-soft"
              >
                <Plus size={13} /> Add author
              </button>
              <p className="mt-1 text-[11px] text-muted">For an organisation, enter its name as the family name and leave the given name empty.</p>
            </fieldset>

            <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
              <div>
                <label htmlFor="sf-year" className={label}>Year</label>
                <input id="sf-year" inputMode="numeric" placeholder="e.g. 2015" className={`${field} ${border("year")}`} value={values.year} onChange={(e) => set("year", e.target.value)} {...describe("year")} />
                {errorText("year")}
              </div>
              <div>
                <label htmlFor="sf-pageCount" className={label}>Total pages <span className="font-normal text-muted">(display only)</span></label>
                <input id="sf-pageCount" inputMode="numeric" className={`${field} ${border("pageCount")}`} value={values.pageCount} onChange={(e) => set("pageCount", e.target.value)} {...describe("pageCount")} />
                {errorText("pageCount")}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
              {optionalRows.map(([k, text]: [OptionalField, string]) => {
                const wide = k === "containerTitle" || k === "doi" || k === "url" || k === "publisher";
                const errKey = k === "doi" || k === "url" ? k : null;
                return (
                  <div key={k} className={wide ? "min-[420px]:col-span-2" : ""}>
                    <label htmlFor={`sf-${k}`} className={label}>{text}</label>
                    <input
                      id={`sf-${k}`}
                      className={`${field} ${errKey ? border(errKey) : "border-line"}`}
                      value={values[k]}
                      onChange={(e) => set(k, e.target.value)}
                      {...(errKey ? describe(errKey) : {})}
                    />
                    {errKey && errorText(errKey)}
                  </div>
                );
              })}
            </div>

            <div>
              <label htmlFor="sf-abstract" className={label}>Abstract</label>
              <textarea id="sf-abstract" rows={4} className={`${field} resize-none ${border("abstract")}`} value={values.abstract} onChange={(e) => set("abstract", e.target.value)} {...describe("abstract")} />
              {errorText("abstract")}
            </div>

          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-4 py-3 sm:px-5">
            <button type="button" onClick={requestClose} className="h-8 rounded-md border border-line px-3 text-xs font-medium text-fg hover:bg-surface">Cancel</button>
            <button type="submit" className="h-8 rounded-md bg-accent-strong px-3.5 text-xs font-medium text-accent-ink hover:bg-accent-strong/90">{submitLabel}</button>
          </div>
        </form>
        <div aria-live="polite" role="status" className="sr-only">{announce}</div>
      </div>
      {discard && (
        <ConfirmDialog
          title="Discard unsaved changes?"
          description={mode === "add" ? "This source has not been added yet. If you close the form now, what you have entered will be lost." : "You have unsaved changes to this source. If you close the form now they will be lost."}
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
