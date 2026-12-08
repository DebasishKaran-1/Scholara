"use client";
import { ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";

/** `defaultOpen` applies when the section is first shown, e.g. to reveal an item navigated to. */
export default function Collapsible({ title, count, defaultOpen = false, children }: { title: string; count?: number; defaultOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="mt-3 border-t border-line pt-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-1.5 text-xs font-medium text-muted hover:text-fg"
      >
        <ChevronRight size={14} className={`transition-transform ${open ? "rotate-90" : ""}`} />
        {title}
        {count !== undefined && <span className="text-muted/70">({count})</span>}
      </button>
      {open && <div className="mt-2 space-y-2">{children}</div>}
    </div>
  );
}
