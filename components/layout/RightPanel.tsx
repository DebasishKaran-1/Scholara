"use client";
import { ListTree, MessageSquare, BookOpen, Library, Quote } from "lucide-react";
import AIChatPanel, { type AIChatPanelProps } from "@/components/research/AIChatPanel";
import OutlinePanel from "@/components/research/OutlinePanel";
import EvidencePanel, { type EvidencePanelProps } from "@/components/research/EvidencePanel";
import ReferencesPanel from "@/components/research/ReferencesPanel";
import SourcesPanel, { type SourcesPanelProps } from "@/components/research/SourcesPanel";
import type { ComponentProps } from "react";
import type { OutlineItem, RightPanelTab } from "@/lib/types";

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
  /** Everything the AI Chat tab needs. */
  chatPanel: AIChatPanelProps;
  /** True when the Evidence or Sources tab was opened from an AI answer: shows a way back (M4-C plan 8.6). */
  returnToChat?: boolean;
  onBackToChat?: () => void;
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
      {p.returnToChat && p.tab !== "chat" && (
        <div className="flex shrink-0 items-center border-b border-line px-3 py-1.5">
          <button type="button" data-back-to-chat onClick={p.onBackToChat} className="text-[11px] font-medium text-accent hover:underline">
            ← Back to AI Chat
          </button>
        </div>
      )}
      <div role="tabpanel" id={`panel-${p.tab}`} aria-labelledby={`tab-${p.tab}`} className="min-h-0 flex-1 overflow-y-auto">
        {p.tab === "outline" && <OutlinePanel items={p.outline} activeId={p.activeOutlineId} onSelect={p.onOutlineSelect} />}
        {p.tab === "sources" && <SourcesPanel {...p.sourcesPanel} />}
        {p.tab === "evidence" && <EvidencePanel {...p.evidencePanel} />}
        {p.tab === "references" && <ReferencesPanel {...p.referencesPanel} />}
        {/* Kept mounted so the conversation survives tab switches. */}
        <div className={`h-full ${p.tab === "chat" ? "" : "hidden"}`}>
          <AIChatPanel {...p.chatPanel} active={p.tab === "chat"} />
        </div>
      </div>
    </div>
  );
}
