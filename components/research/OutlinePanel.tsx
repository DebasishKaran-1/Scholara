import { ListTree } from "lucide-react";
import type { OutlineItem } from "@/lib/types";

interface Props {
  items: OutlineItem[];
  activeId: string | null;
  onSelect: (item: OutlineItem) => void;
}

const INDENT = { 1: "pl-2", 2: "pl-5", 3: "pl-8" } as const;

export default function OutlinePanel({ items, activeId, onSelect }: Props) {
  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
        <ListTree size={22} className="text-muted" />
        <p className="text-sm text-muted">Add headings to your document and they will appear here.</p>
      </div>
    );
  }
  return (
    <nav aria-label="Document outline" className="p-3">
      <ul className="space-y-0.5">
        {items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => onSelect(item)}
              aria-current={activeId === item.id}
              className={`w-full truncate rounded-md py-1.5 pr-2 text-left transition-colors hover:bg-elevated ${INDENT[item.level]} ${
                item.level === 1 ? "text-sm font-semibold" : "text-[13px]"
              } ${activeId === item.id ? "bg-accent-soft text-accent" : item.level === 3 ? "text-muted" : "text-fg"}`}
            >
              {item.text || "Untitled heading"}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
