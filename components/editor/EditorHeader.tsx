"use client";
import { AlertCircle, Check, ChevronRight, Cloud, CloudOff, FolderOpen, Loader2, PanelLeft, PanelRight, Share2, Sparkles } from "lucide-react";
import { useState } from "react";
import IconButton from "@/components/ui/IconButton";
import type { SyncStatus } from "@/components/layout/useSync";
import type { SaveStatus } from "@/lib/types";

interface Props {
  projectName: string;
  title: string;
  saveStatus: SaveStatus;
  /** Shown only while sync is turned on. Clicking retries, or opens the account window when the session ended. */
  sync?: { status: SyncStatus; message: string; onClick: () => void };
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

const SYNC = {
  syncing: { label: "Syncing…", icon: <Loader2 size={13} className="animate-spin" />, tone: "text-muted" },
  synced: { label: "Synced", icon: <Cloud size={13} />, tone: "text-muted" },
  offline: { label: "Offline", icon: <CloudOff size={13} />, tone: "text-muted" },
  failed: { label: "Sync failed · Retry", icon: <AlertCircle size={13} />, tone: "text-red-300" },
  unauthorized: { label: "Sign in to sync", icon: <AlertCircle size={13} />, tone: "text-amber-200" },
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
      {p.sync && p.sync.status !== "off" && (
        <button type="button" data-sync-status={p.sync.status} onClick={p.sync.onClick} title={p.sync.message || SYNC[p.sync.status].label} aria-label={`Sync: ${SYNC[p.sync.status].label}`} className={`ml-2 hidden items-center gap-1.5 rounded-md px-1.5 py-1 text-xs hover:bg-elevated md:flex ${SYNC[p.sync.status].tone}`} role="status" aria-live="polite">
          {SYNC[p.sync.status].icon}
          {SYNC[p.sync.status].label}
        </button>
      )}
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
