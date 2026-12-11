"use client";
import { useState } from "react";
import type { AiPassage } from "@/components/editor/ai-assisted";
import type { WriteTools } from "./write-tools";

/** Lists the AI-assisted passages of the open document so they can be found and un-marked (E1-AC3). Refreshes when opened or after a change. */
export default function AiAssistedList({ write, version }: { write: WriteTools; version: number }) {
  const [open, setOpen] = useState(false);
  const [tick, setTick] = useState(0);
  void version;
  void tick;
  const list: AiPassage[] = open ? write.aiPassages() : [];
  const count = open ? list.length : null;
  return (
    <div data-ai-assisted-list className="mb-2 border-b border-line pb-2 text-[11px] text-muted">
      <button type="button" aria-expanded={open} data-ai-assisted-toggle onClick={() => { setOpen((o) => !o); setTick((t) => t + 1); }} className="font-medium hover:text-fg">
        AI-assisted text in this document{count !== null ? ` (${count})` : ""}
      </button>
      {open && (
        <div className="mt-1.5 space-y-1">
          {list.length === 0 ? (
            <p>None. Text inserted from an answer is marked here so you can find and un-mark it.</p>
          ) : (
            <>
              <ul className="space-y-1">
                {list.map((p) => (
                  <li key={p.from} data-ai-passage className="flex items-start gap-1.5">
                    <button type="button" onClick={() => write.reveal(p.from)} className="min-w-0 flex-1 truncate text-left hover:text-fg" title={p.text}>{p.text || "(citation)"}</button>
                    <button type="button" data-ai-unmark onClick={() => { write.clearAiPassages([p]); setTick((t) => t + 1); }} className="shrink-0 rounded border border-line px-1.5 py-px hover:border-accent/50 hover:text-fg">Remove mark</button>
                  </li>
                ))}
              </ul>
              <button type="button" data-ai-unmark-all onClick={() => { write.clearAiPassages(); setTick((t) => t + 1); }} className="rounded border border-line px-2 py-0.5 hover:border-accent/50 hover:text-fg">Remove all marks</button>
              <p>Removing a mark keeps the text; it only stops it being labelled as AI-assisted.</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
