"use client";
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, FilePlus2, FileText, Library, Pencil, Plus, Quote, Search, Trash2 } from "lucide-react";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import {
  documentsForEvidence, evidenceSourceState, EVIDENCE_TYPE_LABELS, EVIDENCE_TYPES, isEvidenceLinked, queryEvidence, sourceCounts, tagCounts,
  type EvidenceSort,
} from "@/lib/evidence";
import { authorsLine } from "@/lib/sources";
import type { PdfRefState } from "@/lib/pdf-files";
import type { DocumentEvidence, Evidence, EvidenceType, PdfFile, Source } from "@/lib/types";

export interface EvidencePanelProps {
  /** The open document, or null. */
  document: { id: string; title: string } | null;
  evidence: Evidence[];
  links: DocumentEvidence[];
  lookup: (id: string) => Source | undefined;
  /** True when text can be inserted into the open document. */
  canInsert: boolean;
  onAdd: () => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
  onToggleLink: (id: string) => void;
  /** Returns a short message describing what happened. */
  onInsert: (id: string, withCitation: boolean) => string;
  onOpenSource: (sourceId: string) => void;
  onRestoreSource: (sourceId: string) => void;
  /** Evidence captured from a PDF: what its reference points at, and how to open it. */
  pdf: {
    stateOf: (e: Evidence) => PdfRefState | "none";
    fileOf: (e: Evidence) => PdfFile | undefined;
    onOpen: (e: Evidence) => void;
  };
  /** A record to show (from the research search): filters are cleared, and it is expanded, scrolled to and marked. */
  focus?: { id: string; nonce: number } | null;
  /** Called once the focus request has been applied, so it is not applied again when the tab is shown later. */
  onFocusHandled?: () => void;
}

type Scope = "document" | "all";
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sel = "h-8 min-w-0 rounded-md border border-line bg-surface px-1.5 text-xs text-fg";
const btn = "inline-flex h-7 items-center gap-1 rounded-md border border-line px-2 text-[11px] font-medium text-fg transition-colors hover:bg-elevated";
const linkBtn = "rounded px-1 text-[11px] font-medium text-accent underline-offset-2 hover:underline";
const LONG = 320;

const SORTS: { value: EvidenceSort; label: string }[] = [
  { value: "created-desc", label: "Newest first" },
  { value: "created-asc", label: "Oldest first" },
  { value: "updated-desc", label: "Recently edited" },
  { value: "updated-asc", label: "Least recently edited" },
];

export default function EvidencePanel(p: EvidencePanelProps) {
  const [scope, setScope] = useState<Scope>(p.document ? "document" : "all");
  const [text, setText] = useState("");
  const [type, setType] = useState<EvidenceType | "all">("all");
  const [sourceId, setSourceId] = useState<string>("all");
  const [tag, setTag] = useState<string>("all");
  const [sort, setSort] = useState<EvidenceSort>("created-desc");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [pendingDelete, setPendingDelete] = useState<Evidence | null>(null);
  const [notice, setNotice] = useState("");
  const [flash, setFlash] = useState<string | null>(null);

  const focusId = p.focus?.id;
  const focusNonce = p.focus?.nonce;
  const onFocusHandled = p.onFocusHandled;
  const exists = focusId !== undefined && p.evidence.some((e) => e.id === focusId);
  useEffect(() => {
    if (focusId === undefined) return;
    // Applied in a frame, after this render, so the state changes below are not made during an effect's own render.
    const raf = requestAnimationFrame(() => {
      onFocusHandled?.();
      if (!exists) {
        setNotice("That evidence record no longer exists.");
        return;
      }
      // Whatever was filtered, show everything so the record is in the list.
      setScope("all");
      setText("");
      setType("all");
      setSourceId("all");
      setTag("all");
      setOpen((cur) => new Set(cur).add(focusId));
      setFlash(focusId);
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(`[data-evidence="${CSS.escape(focusId)}"]`);
        el?.scrollIntoView({ block: "center" });
        el?.focus({ preventScroll: true });
      });
    });
    return () => cancelAnimationFrame(raf);
    // Runs once per request (the nonce), not when the list changes afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, focusNonce]);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 2200);
    return () => clearTimeout(t);
  }, [flash]);

  const effectiveScope: Scope = p.document ? scope : "all";
  const tags = useMemo(() => tagCounts(p.evidence), [p.evidence]);
  const sources = useMemo(() => sourceCounts(p.evidence), [p.evidence]);
  const shown = useMemo(
    () => queryEvidence(p.evidence, p.links, { text, type, sourceId, tag, sort, documentId: effectiveScope === "document" ? p.document?.id : undefined }),
    [p.evidence, p.links, text, type, sourceId, tag, sort, effectiveScope, p.document?.id],
  );
  const inDocCount = p.document ? p.links.filter((l) => l.documentId === p.document!.id && p.evidence.some((e) => e.id === l.evidenceId)).length : 0;
  const filtering = text.trim() !== "" || type !== "all" || sourceId !== "all" || tag !== "all";

  const sourceLabel = (id: string) => {
    const s = p.lookup(id);
    return s ? `${s.title.length > 48 ? `${s.title.slice(0, 47)}…` : s.title}${s.deletedAt !== undefined ? " (deleted)" : ""}` : `Missing source (${id})`;
  };

  return (
    <div className="flex flex-col gap-3 p-3" data-evidence-panel>
      <div className="flex items-center gap-2">
        <p className="flex-1 text-xs text-muted" data-evidence-count>
          {p.evidence.length === 0 ? "No evidence yet" : filtering || effectiveScope === "document" ? `${shown.length} shown · ${plural(p.evidence.length, "record")} in total` : plural(p.evidence.length, "record")}
        </p>
        <button type="button" onClick={p.onAdd} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent-strong px-2.5 text-xs font-medium text-accent-ink hover:bg-accent-strong/90">
          <Plus size={13} /> Add evidence
        </button>
      </div>

      {p.document && (
        <div role="group" aria-label="Evidence scope" className="grid grid-cols-2 gap-1 rounded-md border border-line p-0.5">
          {(["document", "all"] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={effectiveScope === v}
              onClick={() => setScope(v)}
              className={`h-7 truncate rounded px-2 text-xs font-medium transition-colors ${effectiveScope === v ? "bg-accent-soft text-fg" : "text-muted hover:text-fg"}`}
            >
              {v === "document" ? `This document (${inDocCount})` : `All evidence (${p.evidence.length})`}
            </button>
          ))}
        </div>
      )}

      {p.evidence.length > 0 && (
        <div className="space-y-2">
          <div className="relative">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
            <input
              type="search"
              aria-label="Search evidence"
              placeholder="Search excerpts, notes and tags"
              value={text}
              onChange={(e) => setText(e.target.value)}
              className="h-8 w-full rounded-md border border-line bg-surface pl-8 pr-2 text-xs text-fg placeholder:text-muted"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <select aria-label="Filter by type" value={type} onChange={(e) => setType(e.target.value as EvidenceType | "all")} className={sel}>
              <option value="all">All types</option>
              {EVIDENCE_TYPES.map((t) => <option key={t} value={t}>{EVIDENCE_TYPE_LABELS[t]}</option>)}
            </select>
            <select aria-label="Filter by source" value={sourceId} onChange={(e) => setSourceId(e.target.value)} className={sel}>
              <option value="all">All sources</option>
              {sources.map(({ sourceId: id, count }) => <option key={id} value={id}>{sourceLabel(id)} ({count})</option>)}
            </select>
            <select aria-label="Filter by tag" value={tag} onChange={(e) => setTag(e.target.value)} className={sel}>
              <option value="all">All tags</option>
              {tags.map(({ tag: t, count }) => <option key={t} value={t}>{t} ({count})</option>)}
            </select>
            <select aria-label="Sort evidence" value={sort} onChange={(e) => setSort(e.target.value as EvidenceSort)} className={sel}>
              {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </div>
          {filtering && (
            <button type="button" className={linkBtn} onClick={() => { setText(""); setType("all"); setSourceId("all"); setTag("all"); }}>Clear filters</button>
          )}
        </div>
      )}

      <div role="status" aria-live="polite" className="empty:hidden">
        {notice && <p data-evidence-notice className="text-[11px] leading-relaxed text-fg">{notice}</p>}
      </div>

      {p.evidence.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-4 py-12 text-center" data-evidence-empty>
          <Quote size={22} className="text-muted" />
          <p className="text-sm text-muted">No evidence collected yet.</p>
          <p className="text-xs text-muted/80">Save quotations, findings, statistics and notes from your sources, each linked to the source it came from.</p>
        </div>
      ) : shown.length === 0 ? (
        <div className="px-4 py-10 text-center" data-evidence-none>
          <p className="text-sm text-muted">
            {effectiveScope === "document" && !filtering ? "No evidence is linked to this document yet." : "No evidence matches."}
          </p>
          {effectiveScope === "document" && !filtering && <p className="mt-1 text-xs text-muted/80">Switch to All evidence and add records to this document, or insert them into the text.</p>}
        </div>
      ) : (
        <ul aria-label="Evidence" className="space-y-3">
          {shown.map((e) => {
            const src = p.lookup(e.sourceId);
            const state = evidenceSourceState(e, p.lookup);
            const linked = p.document ? isEvidenceLinked(p.links, p.document.id, e.id) : false;
            const docs = documentsForEvidence(p.links, e.id).length;
            const long = e.excerpt.length > LONG;
            const expanded = open.has(e.id);
            const citable = state === "ok";
            return (
              <li key={e.id} data-evidence={e.id} data-source-state={state} data-linked={linked || undefined} data-focused={flash === e.id || undefined} tabIndex={-1} className={`rounded-md border p-2.5 outline-none transition-colors ${flash === e.id ? "border-accent" : "border-line/70"}`}>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span data-evidence-type={e.type} className="rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-fg">{EVIDENCE_TYPE_LABELS[e.type]}</span>
                  {linked && <span className="rounded border border-line px-1.5 py-0.5 text-[10px] text-muted">In this document</span>}
                  <span className="ml-auto text-[10px] text-muted">{docs === 0 ? "No documents" : plural(docs, "document")}</span>
                </div>

                <p data-evidence-source className="mt-2 text-[11px] leading-snug text-muted">
                  {src ? (
                    <>
                      <span className="font-medium text-fg">{[authorsLine(src), src.year].filter(Boolean).join(" · ") || "No author or year"}</span> · {src.title}
                    </>
                  ) : (
                    <span className="text-amber-200">Source not found (id {e.sourceId})</span>
                  )}
                  {(e.pages || e.section) && <span> · {[e.pages ? `p. ${e.pages}` : "", e.section].filter(Boolean).join(", ")}</span>}
                </p>

                {state !== "ok" && (
                  <p data-evidence-warning={state} className="mt-1.5 flex flex-wrap items-center gap-x-1 text-[11px] leading-relaxed text-amber-200">
                    <AlertTriangle size={12} className="shrink-0" />
                    {state === "deleted" ? "Source deleted. The evidence is kept." : "Source missing. The evidence is kept."}
                    {state === "deleted" ? (
                      <button type="button" className={linkBtn} onClick={() => p.onRestoreSource(e.sourceId)}>Restore source</button>
                    ) : (
                      <button type="button" className={linkBtn} onClick={() => p.onEdit(e.id)}>Relink</button>
                    )}
                  </p>
                )}

                <p data-evidence-excerpt className={`mt-2 whitespace-pre-wrap break-words font-serif text-[13px] leading-relaxed text-fg ${long && !expanded ? "line-clamp-6" : ""}`}>
                  {e.excerpt}
                </p>
                {long && (
                  <button
                    type="button"
                    className={linkBtn}
                    aria-expanded={expanded}
                    onClick={() => setOpen((cur) => { const n = new Set(cur); if (n.has(e.id)) n.delete(e.id); else n.add(e.id); return n; })}
                  >
                    {expanded ? "Show less" : "Show more"}
                  </button>
                )}

                {e.notes && (
                  <div className="mt-2 border-l-2 border-accent/40 pl-2">
                    <p className="text-[10px] font-medium uppercase tracking-wide text-muted">Your notes</p>
                    <p data-evidence-notes className="whitespace-pre-wrap break-words text-xs leading-relaxed text-fg">{e.notes}</p>
                  </div>
                )}
                {e.location && <p className="mt-1.5 break-all text-[11px] text-muted">Location: {e.location}</p>}
                {e.pdf && (() => {
                  const ps = p.pdf.stateOf(e);
                  const f = p.pdf.fileOf(e);
                  return (
                    <p data-evidence-pdf={ps} className="mt-1.5 flex items-start gap-1.5 text-[11px] leading-snug text-muted">
                      <FileText size={12} className="mt-px shrink-0" />
                      {ps === "removed" ? (
                        <span className="min-w-0 break-words text-amber-200">PDF removed. Captured from page {e.pdf.page}; the evidence is kept.</span>
                      ) : (
                        <span className="min-w-0 break-words">{f ? `${f.filename}, page ${e.pdf.page}` : `PDF page ${e.pdf.page}`}</span>
                      )}
                    </p>
                  );
                })()}
                {e.tags.length > 0 && (
                  <ul aria-label="Tags" className="mt-2 flex flex-wrap gap-1">
                    {e.tags.map((t) => (
                      <li key={t}>
                        <button type="button" onClick={() => setTag(t)} className="rounded-full border border-line px-2 py-0.5 text-[10px] text-muted hover:text-fg">#{t}</button>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-line/60 pt-2">
                  <button type="button" className={btn} disabled={!p.canInsert} onClick={() => setNotice(p.onInsert(e.id, false))} aria-label={`Insert evidence text: ${e.excerpt.slice(0, 40)}`}>
                    <FilePlus2 size={12} /> Insert
                  </button>
                  <button
                    type="button"
                    className={`${btn} ${!p.canInsert || !citable ? "opacity-60" : ""}`}
                    aria-disabled={!p.canInsert || !citable}
                    title={citable ? "Insert the text followed by a citation to its source" : "Restore or relink the source to insert a citation"}
                    onClick={() => { if (p.canInsert && citable) setNotice(p.onInsert(e.id, true)); }}
                    aria-label={`Insert evidence text with citation: ${e.excerpt.slice(0, 40)}`}
                  >
                    <Quote size={12} /> Insert with citation
                  </button>
                  {p.document && (
                    <button type="button" className={btn} onClick={() => p.onToggleLink(e.id)} aria-label={`${linked ? "Remove from" : "Add to"} this document: ${e.excerpt.slice(0, 40)}`}>
                      {linked ? "Remove from document" : "Add to document"}
                    </button>
                  )}
                  <button type="button" className={btn} onClick={() => p.onEdit(e.id)} aria-label={`Edit evidence: ${e.excerpt.slice(0, 40)}`}><Pencil size={12} /> Edit</button>
                  {e.pdf && p.pdf.stateOf(e) === "ok" && (
                    <button type="button" className={btn} onClick={() => p.pdf.onOpen(e)} aria-label={`Open PDF page ${e.pdf.page}: ${e.excerpt.slice(0, 40)}`}><FileText size={12} /> Open PDF page</button>
                  )}
                  {state === "ok" && (
                    <button type="button" className={btn} onClick={() => p.onOpenSource(e.sourceId)} aria-label={`Open source: ${src?.title ?? ""}`}><Library size={12} /> Open source</button>
                  )}
                  <button type="button" className={`${btn} text-red-300`} onClick={() => setPendingDelete(e)} aria-label={`Delete evidence: ${e.excerpt.slice(0, 40)}`}><Trash2 size={12} /> Delete</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {pendingDelete && (
        <ConfirmDialog
          title="Delete this evidence?"
          description={`This permanently deletes the excerpt and your notes${documentsForEvidence(p.links, pendingDelete.id).length ? `, and removes it from ${plural(documentsForEvidence(p.links, pendingDelete.id).length, "document")}` : ""}. The source and your documents are not affected. Text you already inserted into a document stays.`}
          confirmLabel="Delete evidence"
          onConfirm={() => { p.onDelete(pendingDelete.id); setPendingDelete(null); setNotice("Evidence deleted."); }}
          onCancel={() => setPendingDelete(null)}
        />
      )}
    </div>
  );
}
