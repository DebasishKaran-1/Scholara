"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, Copy, Library } from "lucide-react";
import { buildReferenceList, referencesHtml, referencesPlainText } from "@/lib/reference-list";
import type { Source } from "@/lib/types";

interface Props {
  hasActiveDoc: boolean;
  /** Live HTML of the open document. The list is derived from its citations on every change. */
  html: string;
  lookup: (id: string) => Source | undefined;
  onEdit: (id: string) => void;
  onRestore: (id: string) => void;
  onViewSource: (id: string) => void;
}

type Feedback = { kind: "ok" | "error"; text: string } | null;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const link = "rounded px-1 text-[11px] font-medium text-accent underline-offset-2 hover:underline";

/** Writes rich and plain text together when the browser allows it, otherwise plain text. Throws if nothing could be written. */
async function writeClipboard(plain: string, html: string): Promise<void> {
  const clip = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  if (!clip) throw new Error("Clipboard access is not available in this browser.");
  if (typeof ClipboardItem !== "undefined" && clip.write) {
    try {
      await clip.write([new ClipboardItem({ "text/plain": new Blob([plain], { type: "text/plain" }), "text/html": new Blob([html], { type: "text/html" }) })]);
      return;
    } catch {
      /* fall back to plain text below */
    }
  }
  await clip.writeText(plain);
}

export default function ReferencesPanel(p: Props) {
  const list = useMemo(() => buildReferenceList(p.html, p.lookup), [p.html, p.lookup]);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const say = (f: Feedback) => {
    setFeedback(f);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setFeedback(null), 4000);
  };

  const copy = async () => {
    if (list.entries.length === 0) return say({ kind: "error", text: "Nothing to copy: this document has no citations yet." });
    try {
      await writeClipboard(referencesPlainText(list.entries), referencesHtml(list.entries));
      say({ kind: "ok", text: `Copied ${plural(list.entries.length, "reference")}.` });
    } catch (e) {
      say({ kind: "error", text: `Could not copy to the clipboard${e instanceof Error && e.message ? `: ${e.message}` : "."}` });
    }
  };

  if (!p.hasActiveDoc) {
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
        <Library size={22} className="text-muted" />
        <p className="text-sm text-muted">Open a document to see its references.</p>
      </div>
    );
  }

  const n = list.entries.length;
  return (
    <div className="flex flex-col gap-3 p-3" data-references>
      <div className="flex items-center gap-2">
        <p className="flex-1 text-xs text-muted" data-references-count>
          {n === 0 ? "No cited sources" : `${plural(n, "cited source")} · APA 7`}
        </p>
        <button
          type="button"
          onClick={copy}
          aria-disabled={n === 0}
          className={`inline-flex h-8 items-center gap-1.5 rounded-md border border-line px-2.5 text-xs font-medium text-fg transition-colors hover:bg-elevated ${n === 0 ? "opacity-60" : ""}`}
        >
          <Copy size={13} /> Copy references
        </button>
      </div>

      <div role="status" aria-live="polite" className="min-h-0 empty:hidden">
        {feedback && (
          <p className={`flex items-start gap-1.5 text-[11px] leading-relaxed ${feedback.kind === "ok" ? "text-fg" : "text-amber-200"}`} data-copy-feedback={feedback.kind}>
            {feedback.kind === "ok" ? <Check size={13} className="mt-px shrink-0 text-accent" /> : <AlertTriangle size={13} className="mt-px shrink-0" />}
            {feedback.text}
          </p>
        )}
      </div>

      {list.unresolved.length > 0 && (
        <div data-references-unresolved className="rounded-md border border-amber-400/40 bg-amber-400/5 p-2.5 text-[11px] leading-relaxed text-amber-200">
          {plural(list.unresolved.length, "cited source")} could not be found in your library, so {list.unresolved.length === 1 ? "it has" : "they have"} no reference. Select the highlighted citation in the text to relink it.
        </div>
      )}

      {n === 0 ? (
        <div className="flex flex-col items-center gap-2 px-4 py-12 text-center" data-references-empty>
          <Library size={22} className="text-muted" />
          <p className="text-sm text-muted">This document has no citations yet.</p>
          <p className="text-xs text-muted/80">Use Cite in the toolbar. Each source you cite appears here once.</p>
        </div>
      ) : (
        <ol aria-label="Reference list" className="space-y-3">
          {list.entries.map((e) => (
            <li key={e.id} data-reference={e.id} data-deleted={e.deleted || undefined} className="rounded-md border border-line/70 p-2.5">
              <p className="font-serif text-[13px] leading-relaxed text-fg" style={{ paddingLeft: "1.25rem", textIndent: "-1.25rem" }}>
                {e.segments.map((s, k) => (s.italic ? <i key={k}>{s.text}</i> : <span key={k}>{s.text}</span>))}
              </p>
              {(e.missing.length > 0 || e.deleted || e.notes.length > 0) && (
                <div className="mt-2 space-y-1 border-t border-line/60 pt-2">
                  {e.deleted && (
                    <p data-reference-warning="deleted" className="flex flex-wrap items-center gap-x-1 text-[11px] leading-relaxed text-amber-200">
                      <AlertTriangle size={12} className="shrink-0" /> Deleted source, still cited.
                      <button type="button" className={link} onClick={() => p.onRestore(e.id)}>Restore</button>
                    </p>
                  )}
                  {e.missing.length > 0 && (
                    <p data-reference-warning="missing" className="flex flex-wrap items-center gap-x-1 text-[11px] leading-relaxed text-amber-200">
                      <AlertTriangle size={12} className="shrink-0" /> Missing: {e.missing.join(", ")}.
                      {!e.deleted && <button type="button" className={link} onClick={() => p.onEdit(e.id)}>Edit source</button>}
                    </p>
                  )}
                  {e.notes.map((t) => (
                    <p key={t} data-reference-warning="note" className="text-[11px] leading-relaxed text-muted">{t}</p>
                  ))}
                </div>
              )}
              <div className="mt-1.5 flex justify-end">
                <button type="button" className={link} onClick={() => p.onViewSource(e.id)}>View in Sources</button>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
