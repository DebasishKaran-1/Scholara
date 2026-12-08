"use client";
import { ListTree, MessageSquare, BookOpen, Library, Quote } from "lucide-react";
import AIChatPanel from "@/components/research/AIChatPanel";
import OutlinePanel from "@/components/research/OutlinePanel";
import EvidencePanel, { type EvidencePanelProps } from "@/components/research/EvidencePanel";
import ReferencesPanel from "@/components/research/ReferencesPanel";
import SourcesPanel, { type SourcesPanelProps } from "@/components/research/SourcesPanel";
import type { ComponentProps } from "react";
import type { OutlineItem, RightPanelTab, Source } from "@/lib/types";

interface Props {
  tab: RightPanelTab;
  onTabChange: (t: RightPanelTab) => void;
  outline: OutlineItem[];
  activeOutlineId: string | null;
  onOutlineSelect: (i: OutlineItem) => void;
  /** Everything the Sources tab needs. */
  sourcesPanel: SourcesPanelProps;
  /** Everything the Evidence tab needs. */
  evidencePanel: EvidencePanelProps;
  /** Everything the References tab needs. */
  referencesPanel: ComponentProps<typeof ReferencesPanel>;
  /** Active sources, for the chat panel. */
  sources: Source[];
  selectionText: string;
  onCitationClick: (id: string) => void;
}

const TABS = [
  { id: "outline", label: "Outline", icon: ListTree },
  { id: "sources", label: "Sources", icon: BookOpen },
  { id: "evidence", label: "Evidence", icon: Quote },
  { id: "references", label: "References", icon: Library },
  { id: "chat", label: "AI Chat", icon: MessageSquare },
] as const;

export default function RightPanel(p: Props) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div role="tablist" aria-label="Research assistant" className="flex h-12 shrink-0 items-stretch border-b border-line px-1">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            role="tab"
            id={`tab-${id}`}
            aria-selected={p.tab === id}
            aria-controls={`panel-${id}`}
            title={label}
            onClick={() => p.onTabChange(id)}
            className={`-mb-px flex min-w-0 flex-1 items-center justify-center gap-1.5 border-b-2 px-0.5 text-[11px] font-medium transition-colors ${p.tab === id ? "border-accent bg-accent-soft/60 text-fg" : "border-transparent text-muted hover:bg-elevated/50 hover:text-fg"}`}
          >
            {/* Five tabs do not fit with icons and labels: wide panels show labels, narrow ones show icons (the label stays as the accessible name). */}
            <Icon size={16} aria-hidden className={`shrink-0 min-[420px]:hidden ${p.tab === id ? "text-accent" : ""}`} />
            <span className="sr-only min-[420px]:not-sr-only min-[420px]:truncate">{label}</span>
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${p.tab}`} aria-labelledby={`tab-${p.tab}`} className="min-h-0 flex-1 overflow-y-auto">
        {p.tab === "outline" && <OutlinePanel items={p.outline} activeId={p.activeOutlineId} onSelect={p.onOutlineSelect} />}
        {p.tab === "sources" && <SourcesPanel {...p.sourcesPanel} />}
        {p.tab === "evidence" && <EvidencePanel {...p.evidencePanel} />}
        {p.tab === "references" && <ReferencesPanel {...p.referencesPanel} />}
        {/* Kept mounted so the conversation survives tab switches. */}
        <div className={`h-full ${p.tab === "chat" ? "" : "hidden"}`}>
          <AIChatPanel sources={p.sources} selectionText={p.selectionText} onCitationClick={p.onCitationClick} />
        </div>
      </div>
    </div>
  );
}
