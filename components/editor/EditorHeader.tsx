"use client";
import { AlertCircle, Check, ChevronRight, FolderOpen, Loader2, PanelLeft, PanelRight, Share2, Sparkles } from "lucide-react";
import { useState } from "react";
import IconButton from "@/components/ui/IconButton";
import type { SaveStatus } from "@/lib/types";

interface Props {
  projectName: string;
  title: string;
  saveStatus: SaveStatus;
  autocomplete: boolean;
  onToggleAutocomplete: () => void;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
}

const STATUS = {
  saved: { label: "Saved", icon: <Check size={13} /> },
  saving: { label: "Saving…", icon: <Loader2 size={13} className="animate-spin" /> },
  unsaved: { label: "Unsaved changes", icon: <span className="h-1.5 w-1.5 rounded-full bg-muted" /> },
  error: { label: "Could not save", icon: <AlertCircle size={13} className="text-red-300" /> },
} as const;

export default function EditorHeader(p: Props) {
  const [shared, setShared] = useState(false);
  const status = STATUS[p.saveStatus];

  const share = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
    } catch {
      /* clipboard unavailable; still show feedback */
    }
    setShared(true);
    setTimeout(() => setShared(false), 1800);
  };

  // While a side panel is open as an overlay (sidebar below lg, research panel below xl), the header is lifted above the backdrop so its hide button can be used.
  return (
    <header className={`flex h-12 shrink-0 items-center gap-2 border-b border-line px-3 ${p.rightCollapsed ? "" : "max-xl:relative max-xl:z-[35]"} ${p.leftCollapsed ? "" : "max-lg:relative max-lg:z-[35]"}`}>
      <IconButton label={p.leftCollapsed ? "Show sidebar" : "Hide sidebar"} onClick={p.onToggleLeft} active={!p.leftCollapsed}>
        <PanelLeft size={17} />
      </IconButton>
      <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1 text-sm">
        <FolderOpen size={13} className="hidden shrink-0 text-muted/70 sm:block" />
        <span className="hidden truncate text-xs text-muted sm:inline">{p.projectName}</span>
        <ChevronRight size={13} className="hidden shrink-0 text-muted/50 sm:block" />
        <span aria-current="page" className="truncate text-[15px] font-semibold tracking-tight text-fg">{p.title}</span>
      </nav>
      <span className={`ml-3 hidden items-center gap-1.5 text-xs md:flex ${p.saveStatus === "error" ? "text-red-300" : "text-muted"}`} role="status" aria-live="polite">
        {status.icon}
        {status.label}
      </span>
      <div className="ml-auto flex items-center gap-1">
        <button
          type="button"
          role="switch"
          aria-checked={p.autocomplete}
          onClick={p.onToggleAutocomplete}
          title="Inline suggestions: Tab accepts, Esc dismisses"
          className={`flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors ${
            p.autocomplete ? "bg-accent-soft text-accent" : "text-muted hover:bg-elevated hover:text-fg"
          }`}
        >
          <Sparkles size={14} />
          <span className="hidden lg:inline">Autocomplete {p.autocomplete ? "on" : "off"}</span>
        </button>
        <button
          type="button"
          onClick={share}
          className="flex h-8 items-center gap-1.5 rounded-md border border-line px-2.5 text-xs font-medium text-fg transition-colors hover:bg-elevated"
        >
          {shared ? <Check size={14} /> : <Share2 size={14} />}
          {shared ? "Link copied" : "Share"}
        </button>
        <IconButton label={p.rightCollapsed ? "Show research panel" : "Hide research panel"} onClick={p.onToggleRight} active={!p.rightCollapsed}>
          <PanelRight size={17} />
        </IconButton>
      </div>
    </header>
  );
}
