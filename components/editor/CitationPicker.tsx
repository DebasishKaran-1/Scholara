"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import SourceChooser from "@/components/research/SourceChooser";
import type { CitationMode } from "@/lib/citation-model";
import type { Source } from "@/lib/types";

interface Props {
  /** The Cite button. The popover opens under it. */
  anchor: HTMLElement;
  sources: Source[];
  attachedIds: ReadonlySet<string>;
  onInsert: (ids: string[], mode: CitationMode) => void;
  onClose: () => void;
}

const MODES: { value: CitationMode; label: string }[] = [
  { value: "parenthetical", label: "Parenthetical" },
  { value: "narrative", label: "Narrative" },
];

/** Lightweight popover for inserting a citation: search, pick one or several sources, press Enter. */
export default function CitationPicker({ anchor, sources, attachedIds, onInsert, onClose }: Props) {
  const [selected, setSelected] = useState<string[]>([]);
  const [mode, setMode] = useState<CitationMode>("parenthetical");
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; room: number } | null>(null);

  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const w = ref.current?.offsetWidth ?? 352;
      const top = r.bottom + 6;
      // Room below the button. The picker shrinks its list to fit, so Insert never ends up off-screen.
      setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)), top, room: window.innerHeight - top - 8 });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor]);

  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !anchor.contains(t)) closeRef.current();
    };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [anchor]);

  const toggle = (id: string) => setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  const commit = (highlighted: string | null) => {
    const ids = selected.length > 0 ? selected : highlighted ? [highlighted] : [];
    if (ids.length > 0) onInsert(ids, mode);
  };

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label="Insert citation"
      style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, opacity: pos ? 1 : 0, maxHeight: pos?.room, overflowY: "auto" }}
      className="fixed z-50 w-[22rem] max-w-[calc(100vw-1rem)] rounded-lg border border-line bg-elevated p-2.5 shadow-lg"
    >
      <SourceChooser
        autoFocus
        sources={sources}
        attachedIds={attachedIds}
        selected={selected}
        onToggle={toggle}
        onCommit={commit}
        onCancel={onClose}
        label="Search sources to cite"
        // About 150px of the picker is search box, style toggle, Insert and hint.
        listMaxHeight={pos ? Math.min(256, Math.max(96, pos.room - 170)) : 256}
      />
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5">
        <div role="group" aria-label="Citation style" className="flex gap-0.5 rounded-md border border-line bg-bg p-0.5">
          {MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              aria-pressed={mode === m.value}
              // Keep focus in the search box so Enter still inserts after choosing a style.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setMode(m.value)}
              className={`h-6 rounded px-2 text-[11px] font-medium transition-colors ${mode === m.value ? "bg-accent-soft text-fg" : "text-muted hover:text-fg"}`}
            >
              {m.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          disabled={selected.length === 0}
          onClick={() => commit(null)}
          className="h-7 rounded-md bg-accent-strong px-3 text-xs font-medium text-accent-ink transition-colors hover:bg-accent-strong/90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {selected.length > 1 ? `Insert ${selected.length} sources` : "Insert"}
        </button>
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-muted">Enter inserts the highlighted source. Shift+Enter adds it to a multi-source citation first.</p>
    </div>,
    document.body,
  );
}
