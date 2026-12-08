"use client";
import { Check } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { matchesQuery } from "@/lib/source-search";
import { authorsLine } from "@/lib/sources";
import type { Source } from "@/lib/types";

interface Props {
  sources: Source[];
  /** Sources already attached to the open document. They are listed first and marked. */
  attachedIds: ReadonlySet<string>;
  /** Hidden from the list, e.g. sources a citation already contains. */
  excludeIds?: ReadonlySet<string>;
  selected: readonly string[];
  /** Click, or Shift+Enter on the highlighted row. */
  onToggle: (id: string) => void;
  /** Enter. Receives the highlighted row, or null when the list is empty. */
  onCommit: (highlightedId: string | null) => void;
  /** Escape. */
  onCancel: () => void;
  autoFocus?: boolean;
  multiple?: boolean;
  label?: string;
  /** Maximum height of the result list in px. Defaults to 256. Lower it when space is tight. */
  listMaxHeight?: number;
}

const LIMIT = 50;

/**
 * Search box plus listbox over the global library. Focus stays in the search box; Arrow keys move the
 * highlight (aria-activedescendant), Enter commits, Shift+Enter toggles the highlighted row.
 */
export default function SourceChooser({ sources, attachedIds, excludeIds, selected, onToggle, onCommit, onCancel, autoFocus, multiple = true, label = "Search sources", listMaxHeight = 256 }: Props) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const uid = useId();
  const listRef = useRef<HTMLUListElement>(null);

  // Not deferred: Enter acts on the list the user is looking at, so it must match the text typed so far.
  // Searching is fast (about 2 ms warm at 2,500 sources), so there is nothing to gain from deferring it.
  const results = useMemo(() => {
    const pool = excludeIds ? sources.filter((s) => !excludeIds.has(s.id)) : sources;
    return query.trim() ? pool.filter((s) => matchesQuery(s, query)) : [...pool].sort((a, b) => Number(attachedIds.has(b.id)) - Number(attachedIds.has(a.id)));
  }, [sources, excludeIds, query, attachedIds]);

  const shown = results.slice(0, LIMIT);
  const at = Math.min(active, Math.max(0, shown.length - 1));
  const optionId = (i: number) => `${uid}-opt-${i}`;

  useEffect(() => {
    listRef.current?.querySelector(`[id="${optionId(at)}"]`)?.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive(Math.min(at + 1, shown.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive(Math.max(at - 1, 0)); }
    else if (e.key === "Home" && e.ctrlKey) { e.preventDefault(); setActive(0); }
    else if (e.key === "End" && e.ctrlKey) { e.preventDefault(); setActive(shown.length - 1); }
    else if (e.key === "Enter") {
      e.preventDefault();
      const id = shown[at]?.id ?? null;
      if (e.shiftKey && id) onToggle(id);
      else onCommit(id);
    } else if (e.key === "Escape") {
      e.preventDefault();
      // Handled here. React and the card's own listener are both attached to `document`, so only
      // stopImmediatePropagation keeps Escape from also closing whatever hosts this chooser.
      e.nativeEvent.stopImmediatePropagation();
      onCancel();
    }
  };

  return (
    <div>
      <input
        type="search"
        role="combobox"
        aria-label={label}
        aria-expanded="true"
        aria-controls={`${uid}-list`}
        aria-activedescendant={shown.length ? optionId(at) : undefined}
        aria-autocomplete="list"
        autoFocus={autoFocus}
        placeholder="Search title, author, year or DOI"
        value={query}
        onChange={(e) => { setQuery(e.target.value); setActive(0); }}
        onKeyDown={onKeyDown}
        className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-fg placeholder:text-muted"
      />
      <ul id={`${uid}-list`} ref={listRef} role="listbox" aria-label="Sources" aria-multiselectable={multiple} style={{ maxHeight: listMaxHeight }} className="mt-2 space-y-0.5 overflow-y-auto">
        {shown.map((s, i) => {
          const isSelected = selected.includes(s.id);
          return (
            <li
              key={s.id}
              id={optionId(i)}
              role="option"
              aria-selected={isSelected}
              // Keep focus in the search box while clicking rows.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { setActive(i); onToggle(s.id); }}
              className={`flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 ${i === at ? "bg-surface ring-1 ring-accent/50" : "hover:bg-surface"}`}
            >
              <span aria-hidden className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${isSelected ? "border-accent bg-accent-soft text-accent" : "border-line"}`}>
                {isSelected && <Check size={11} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 block text-xs font-medium leading-snug text-fg">{s.title}</span>
                <span className="block truncate text-[11px] text-muted">{[authorsLine(s), s.year].filter(Boolean).join(" · ") || "No author or year"}</span>
              </span>
              {attachedIds.has(s.id) && <span className="mt-0.5 shrink-0 rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-fg">In this document</span>}
            </li>
          );
        })}
      </ul>
      {shown.length === 0 && (
        <p className="px-2 py-4 text-center text-xs text-muted">
          {sources.length === 0 ? "No sources yet. Add one in the Sources tab." : query.trim() ? `No sources match “${query}”.` : "Every source is already included."}
        </p>
      )}
      {results.length > LIMIT && <p className="px-2 pt-1.5 text-[11px] text-muted">Showing the first {LIMIT} of {results.length}. Keep typing to narrow the list.</p>}
      <p aria-live="polite" className="sr-only">
        {shown.length === 0 ? "No results" : `${results.length} result${results.length === 1 ? "" : "s"}. ${selected.length} selected.`}
      </p>
    </div>
  );
}
