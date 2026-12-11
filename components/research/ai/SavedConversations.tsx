"use client";
import type { ConversationSummary } from "@/lib/ai/conversation";
import type { PersistState } from "@/lib/ai/client/persistent-store";

interface Props {
  state: PersistState;
  history: ConversationSummary[];
  activeId?: string;
  busy: boolean;
  onOpenList: () => void;
  onOpen: (id: string) => void;
  onRetry: () => void;
}

/** Shown only while "save AI conversations to my account" is on. Says what is saved, what is waiting, and lists earlier conversations. */
export default function SavedConversations({ state, history, activeId, busy, onOpenList, onOpen, onRetry }: Props) {
  const earlier = history.filter((h) => h.id !== activeId && h.messageCount > 0);
  const status =
    state.paused === "unauthorized" ? "Not saving: your session ended. Sign in again in Account and backup."
    : state.pending > 0 ? `${state.pending} change${state.pending === 1 ? "" : "s"} not saved to your account yet${state.lastError ? ` — ${state.lastError}` : ""}`
    : "Conversations are saved to your account.";
  return (
    <section data-saved-conversations aria-label="Saved conversations" className="rounded-lg border border-line px-3 py-2 text-[11px] text-muted">
      <p role="status" data-persist-status className={state.pending > 0 || state.paused ? "text-amber-200" : ""}>
        {status}
        {(state.pending > 0 || state.paused) && <button type="button" onClick={onRetry} className="ml-2 underline hover:text-fg">Try now</button>}
      </p>
      {state.rejected > 0 && <p className="mt-1 text-amber-200">{state.rejected} message{state.rejected === 1 ? " was" : "s were"} too large or over a limit and stayed on this page only.</p>}
      <details onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && onOpenList()} className="mt-1">
        <summary className="cursor-pointer select-none hover:text-fg">Earlier conversations about this document</summary>
        {earlier.length === 0 ? (
          <p className="mt-1">None saved yet.</p>
        ) : (
          <ul className="mt-1 space-y-1">
            {earlier.map((h) => (
              <li key={h.id}>
                <button type="button" disabled={busy} data-open-conversation={h.id} onClick={() => onOpen(h.id)} className="w-full truncate rounded-md px-2 py-1 text-left hover:bg-elevated hover:text-fg disabled:opacity-50">
                  {h.title} <span className="text-muted/70">· {h.messageCount} message{h.messageCount === 1 ? "" : "s"} · {new Date(h.updatedAt).toLocaleDateString()}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </details>
    </section>
  );
}
