"use client";
import { ArrowUpRight, Plus, RotateCcw, Unlink2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import SourceChooser from "@/components/research/SourceChooser";
import {
  addCitationSources, relinkCitationSource, removeCitationSource, setCitationLocator, setCitationMode,
  type CitationData, type CitationMode,
} from "@/lib/citation-model";
import { formatLocator, renderCitation, type SourceLookup } from "@/lib/citation-style";
import { authorsLine, sourceBadge } from "@/lib/sources";
import type { Source } from "@/lib/types";

interface Props {
  data: CitationData;
  lookup: SourceLookup;
  /** The active library, for adding and relinking. Deleted sources are never offered. */
  sources: Source[];
  attachedIds: ReadonlySet<string>;
  /** The citation in the text. The card sits next to it and follows it. */
  anchorEl: HTMLElement;
  /** Edits are applied to the document immediately, so undo works. */
  onChange: (next: CitationData) => void;
  onClose: (reason: "escape" | "outside") => void;
  onViewSource: (id: string) => void;
  onRestore: (id: string) => void;
}

const GAP = 8;
const MARGIN = 12;
const btn = "inline-flex h-7 items-center justify-center gap-1.5 rounded-md border border-line px-2.5 text-xs font-medium text-fg transition-colors hover:bg-surface";
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Draft text that is committed on blur or Enter, so typing a locator does not create an undo step per key. */
function LocatorField({ id, value, onCommit }: { id: string; value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    setDraft(value);
  }
  const inputId = `cc-loc-${id}`;
  const shown = formatLocator(draft);
  return (
    <div className="mt-2.5">
      <label htmlFor={inputId} className="mb-1 block text-[11px] font-medium text-muted">Page or locator <span className="font-normal">(optional)</span></label>
      <input
        id={inputId}
        value={draft}
        placeholder="e.g. 5, 12–14 or Chapter 3"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => onCommit(draft)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onCommit(draft);
          }
        }}
        className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-fg placeholder:text-muted"
      />
      {shown && shown !== draft.trim() && <p className="mt-1 text-[11px] text-muted">Shown as “{shown}”.</p>}
    </div>
  );
}

type Sub = null | { kind: "add" } | { kind: "relink"; id: string };

/** Card opened by clicking a citation: shows what it cites, and lets the user edit or repair it. */
export default function CitationCard({ data, lookup, sources, attachedIds, anchorEl, onChange, onClose, onViewSource, onRestore }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [sub, setSub] = useState<Sub>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const rendered = useMemo(() => renderCitation(data, lookup), [data, lookup]);

  // Place under the citation, flip above when there is no room, and stay inside the viewport.
  // Runs after every render, because editing changes the width of the citation text. It cannot loop:
  // the state is only set when the computed position differs from the current one.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const a = anchorEl.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.min(Math.max(MARGIN, a.left + a.width / 2 - w / 2), Math.max(MARGIN, window.innerWidth - w - MARGIN));
    const below = a.bottom + GAP;
    const top = below + h > window.innerHeight - MARGIN ? Math.max(MARGIN, a.top - GAP - h) : below;
    setPos((cur) => (cur && cur.left === left && cur.top === top ? cur : { left, top }));
  });

  // Take focus so keyboard and screen-reader users land in the card. (opacity, not visibility, hides it
  // until it is positioned: a visibility:hidden element cannot be focused.)
  useEffect(() => {
    ref.current?.focus();
  }, []);

  const closeRef = useRef(onClose);
  const subRef = useRef(sub);
  useEffect(() => {
    closeRef.current = onClose;
    subRef.current = sub;
  });

  useEffect(() => {
    // A locator being typed is committed on blur; blur it first so closing never drops the edit.
    const flush = () => {
      const active = document.activeElement as HTMLElement | null;
      if (active && ref.current?.contains(active)) active.blur();
    };
    const down = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      // Clicks on a citation are handled by the editor, which opens or toggles the card itself.
      if (!ref.current?.contains(t) && !t.closest("[data-citation]")) {
        flush();
        closeRef.current("outside");
      }
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (subRef.current) {
          setSub(null);
          setChosen([]);
        } else {
          flush();
          closeRef.current("escape");
        }
        return;
      }
      if (e.key !== "Tab" || !ref.current?.contains(document.activeElement)) return;
      const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (items.length === 0) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, []);

  const leaveSub = () => {
    setSub(null);
    setChosen([]);
  };

  const remove = (id: string) => {
    const r = removeCitationSource(data, id);
    if (!r.ok) {
      setMessage("A citation needs at least one source. To remove the whole citation, delete it in the text.");
      return;
    }
    setMessage("Source removed from this citation. It is still in your library.");
    onChange(r.data);
  };

  const relink = (fromId: string, toId: string) => {
    const r = relinkCitationSource(data, fromId, toId);
    if (!r.ok) {
      setMessage(r.reason === "already-cited" ? "This citation already includes that source." : "That entry is no longer part of this citation.");
      return;
    }
    const target = lookup(toId);
    setMessage(`Relinked to ${target?.title ?? "the chosen source"}.`);
    onChange(r.data);
    leaveSub();
  };

  const addAll = (ids: string[]) => {
    if (ids.length === 0) return;
    setMessage(`Added ${ids.length} source${ids.length === 1 ? "" : "s"} to this citation.`);
    onChange(addCitationSources(data, ids));
    leaveSub();
  };

  const modes: { value: CitationMode; label: string }[] = [
    { value: "parenthetical", label: "Parenthetical" },
    { value: "narrative", label: "Narrative" },
  ];
  const single = data.ids.length === 1;

  const item = (id: string) => {
    const source = lookup(id);
    const locator = data.locators[id] ?? "";
    const removeBtn = (title: string) => (
      <button
        type="button"
        onClick={() => remove(id)}
        aria-disabled={single || undefined}
        aria-label={`Remove ${title} from this citation`}
        title={single ? "A citation needs at least one source" : "Remove from this citation (keeps it in your library)"}
        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface hover:text-fg ${single ? "opacity-50" : ""}`}
      >
        <X size={13} />
      </button>
    );

    if (!source) {
      return (
        <li key={id} data-state="missing" className="rounded-md border border-amber-400/40 bg-amber-400/5 p-3">
          <div className="flex items-start gap-2">
            <p className="flex-1 text-xs font-medium text-amber-200">Missing source</p>
            {removeBtn("missing source")}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            No source in your library has the id <span className="break-all font-mono text-[11px]">{id}</span>, so this citation cannot be resolved. It has been kept in place.
            {single && data.label ? <> It used to read “{data.label}”.</> : null}
          </p>
          <button type="button" onClick={() => { setSub({ kind: "relink", id }); setChosen([]); }} className={`${btn} mt-2.5`}>
            <Unlink2 size={13} /> Relink to a source
          </button>
        </li>
      );
    }

    if (source.deletedAt !== undefined) {
      return (
        <li key={id} data-state="deleted" className="rounded-md border border-line p-3">
          <div className="flex items-start gap-2">
            <p className="flex-1 text-xs font-medium text-muted">Deleted source: {source.title}</p>
            {removeBtn(source.title)}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted">The citation is kept and works again once the source is restored.</p>
          <button type="button" onClick={() => onRestore(id)} className={`${btn} mt-2.5`}>
            <RotateCcw size={13} /> Restore source
          </button>
        </li>
      );
    }

    return (
      <li key={id} data-state="ok" className="rounded-md border border-line p-3">
        <div className="flex items-start gap-2">
          <span className="mt-0.5 rounded bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent">{sourceBadge(id)}</span>
          <h3 className="min-w-0 flex-1 text-[13px] font-medium leading-snug text-fg">{source.title}</h3>
          {removeBtn(source.title)}
        </div>
        <p className="mt-1.5 text-xs text-muted">{authorsLine(source) || "No authors recorded"}</p>
        <p className="text-xs text-muted">
          {[source.containerTitle, source.year].filter(Boolean).join(" · ")}
          {source.pageCount ? ` · ${source.pageCount} pp.` : ""}
        </p>
        {single && source.abstract && (
          <div className="mt-2.5 border-t border-line pt-2.5">
            <p className="text-[11px] font-medium uppercase tracking-wider text-muted">Abstract</p>
            <p className="mt-1 line-clamp-4 text-xs leading-relaxed text-fg/90">{source.abstract}</p>
          </div>
        )}
        <LocatorField id={id} value={locator} onCommit={(v) => { const next = setCitationLocator(data, id, v); if (next !== data) onChange(next); }} />
        <button type="button" onClick={() => onViewSource(id)} className={`${btn} mt-2.5 w-full`}>
          View in Sources <ArrowUpRight size={13} />
        </button>
      </li>
    );
  };

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Source details"
      tabIndex={-1}
      data-citation-card
      style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, opacity: pos ? 1 : 0 }}
      className="fixed z-50 max-h-[min(34rem,calc(100dvh-1.5rem))] w-[min(22rem,calc(100vw-1.5rem))] overflow-y-auto rounded-lg border border-line bg-elevated p-3.5 shadow-lg outline-none"
    >
      {sub === null ? (
        <>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] uppercase tracking-wider text-muted">{single ? "Cited source" : `Citation of ${data.ids.length} sources`}</span>
          </div>
          <p data-citation-preview className="mt-1.5 text-sm leading-snug text-fg">
            {rendered.segments.map((s, i) => (s.italic ? <em key={i}>{s.text}</em> : <span key={i}>{s.text}</span>))}
          </p>
          <div role="group" aria-label="Citation style" className="mt-2.5 flex gap-0.5 rounded-md border border-line bg-bg p-0.5">
            {modes.map((m) => (
              <button
                key={m.value}
                type="button"
                aria-pressed={data.mode === m.value}
                onClick={() => onChange(setCitationMode(data, m.value))}
                className={`flex h-6 flex-1 items-center justify-center rounded text-[11px] font-medium transition-colors ${data.mode === m.value ? "bg-accent-soft text-fg" : "text-muted hover:text-fg"}`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <ul className="mt-3 space-y-2.5">{data.ids.map(item)}</ul>
          <button type="button" onClick={() => { setSub({ kind: "add" }); setChosen([]); }} className={`${btn} mt-3 w-full`}>
            <Plus size={13} /> Add another source
          </button>
        </>
      ) : sub.kind === "add" ? (
        <>
          <h3 className="mb-2 text-xs font-medium text-fg">Add sources to this citation</h3>
          <SourceChooser
            autoFocus
            sources={sources}
            attachedIds={attachedIds}
            excludeIds={new Set(data.ids)}
            selected={chosen}
            onToggle={(id) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]))}
            onCommit={(h) => addAll(chosen.length > 0 ? chosen : h ? [h] : [])}
            onCancel={leaveSub}
            label="Search sources to add"
          />
          <div className="mt-2.5 flex justify-end gap-2">
            <button type="button" onClick={leaveSub} className={btn}>Back</button>
            <button type="button" disabled={chosen.length === 0} onClick={() => addAll(chosen)} className="h-7 rounded-md bg-accent-strong px-3 text-xs font-medium text-accent-ink hover:bg-accent-strong/90 disabled:cursor-not-allowed disabled:opacity-50">
              {chosen.length > 1 ? `Add ${chosen.length} sources` : "Add"}
            </button>
          </div>
        </>
      ) : (
        <>
          <h3 className="text-xs font-medium text-fg">Relink to a source</h3>
          <p className="mb-2 mt-1 text-[11px] leading-relaxed text-muted">Choose the source this citation should point to. Nothing is changed until you confirm.</p>
          <SourceChooser
            autoFocus
            multiple={false}
            sources={sources}
            attachedIds={attachedIds}
            excludeIds={new Set(data.ids.filter((x) => x !== sub.id))}
            selected={chosen}
            onToggle={(id) => setChosen([id])}
            onCommit={(h) => { const id = chosen[0] ?? h; if (id) relink(sub.id, id); }}
            onCancel={leaveSub}
            label="Search sources to relink to"
          />
          <div className="mt-2.5 flex justify-end gap-2">
            <button type="button" onClick={leaveSub} className={btn}>Cancel</button>
            <button type="button" disabled={chosen.length === 0} onClick={() => relink(sub.id, chosen[0])} className="h-7 rounded-md bg-accent-strong px-3 text-xs font-medium text-accent-ink hover:bg-accent-strong/90 disabled:cursor-not-allowed disabled:opacity-50">
              Relink
            </button>
          </div>
        </>
      )}
      <p role="status" aria-live="polite" className={message ? "mt-2.5 text-[11px] leading-relaxed text-muted" : "sr-only"}>{message}</p>
    </div>
  );
}
