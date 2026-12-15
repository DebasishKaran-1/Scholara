"use client";
import { ArrowUp, Bot, Loader2, Mic, Square, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import AnswerView from "@/components/research/ai/AnswerView";
import AiAssistedList from "@/components/research/ai/AiAssistedList";
import EvidenceFinder from "@/components/research/ai/EvidenceFinder";
import SavedConversations from "@/components/research/ai/SavedConversations";
import SemanticToggle from "@/components/research/ai/SemanticToggle";
import SynthesisComposer from "@/components/research/ai/SynthesisComposer";
import type { WriteTools } from "@/components/research/ai/write-tools";
import { planInsertion } from "@/lib/ai/insert/plan";
import type { ChatLibrary, ChatNav } from "@/components/research/ai/citation-view";
import { useAiChat, type UseAiChatArgs } from "@/components/research/useAiChat";
import { useVoiceInput } from "@/components/research/useVoiceInput";
import { appendTranscript } from "@/components/research/voice-input-helpers";
import type { ChatScope } from "@/lib/ai/types";
import { SUGGESTED_QUESTIONS } from "@/lib/mock-data";

/**
 * The AI Chat tab (M4-B): the existing panel layout, now answering from the user's research through /api/ai/chat.
 * Retrieval, budgets, citations and conversation storage live in lib/ai; this component only renders them.
 */

export interface AIChatPanelProps extends UseAiChatArgs {
  documentTitle: string | null;
  /** The 280-character display copy of the selection (the full text is read at send time). */
  selectionText: string;
  library: ChatLibrary;
  nav: ChatNav;
  /** What the tab may write into the open document (M4-E). */
  write: WriteTools;
  /** False while another right-panel tab is shown (the panel stays mounted but hidden). */
  active?: boolean;
}

const WELCOME = "Hello. I can help you explore this document and its sources. Ask a question, or choose one of the suggestions below.";
const SCOPES: readonly (readonly [ChatScope, string])[] = [
  ["document", "This document"],
  ["selection", "Selected text"],
  ["project", "This project"],
];
type Mode = "ask" | "synthesize" | "find";
const MODES: readonly (readonly [Mode, string])[] = [
  ["ask", "Ask"],
  ["synthesize", "Synthesize"],
  ["find", "Find evidence"],
];
const SCOPE_LABEL: Record<ChatScope, string> = { document: "This document", selection: "Selected text", project: "This project" };

const timer = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/* First-use notice (B-D6). Remembered under its own key; the "scholara:v1" payload is never touched. */
export const NOTICE_KEY = "scholara:ai-notice-seen";
const noticeListeners = new Set<() => void>();
const readNoticeSeen = () => {
  try {
    return window.localStorage.getItem(NOTICE_KEY) === "1";
  } catch {
    return false;
  }
};
const subscribeNotice = (cb: () => void) => {
  noticeListeners.add(cb);
  return () => noticeListeners.delete(cb);
};
const dismissNotice = () => {
  try {
    window.localStorage.setItem(NOTICE_KEY, "1");
  } catch {
    /* storage unavailable: the notice simply shows again next time */
  }
  noticeListeners.forEach((l) => l());
};

function FirstUseNotice({ provider, onDismiss }: { provider: "groq" | "mock" | null; onDismiss: () => void }) {
  return (
    <section aria-label="About AI answers" className="rounded-lg border border-line bg-surface p-3 text-[11px] leading-relaxed text-muted">
      <h3 className="mb-1 text-xs font-medium text-fg">About AI answers</h3>
      {provider === "mock" ? (
        <p>This server uses Scholara&apos;s built-in test provider. Nothing is sent to Groq or anywhere else; answers and voice transcripts are placeholders.</p>
      ) : (
        <>
          <p>
            Answers come from <span className="text-fg">Groq</span> (GroqCloud, a US company; data is stored in Google Cloud in the United States), using its{" "}
            <span className="text-fg">free API tier</span>. There is no cost, and Scholara never upgrades the plan or switches to a paid service.
          </p>
          <p className="mt-1.5">When you ask a question, Scholara sends Groq your question, the last few turns of this conversation, and the passages it selects from this project only:</p>
          <ul className="mt-1 list-disc pl-4">
            <li>text from your document, or your selected text;</li>
            <li>evidence excerpts and your notes on them;</li>
            <li>source details: title, authors, year, journal and abstract;</li>
            <li>text extracted from your PDFs, with page numbers.</li>
          </ul>
          <p className="mt-1.5">Synthesize mode sends only the passages of the sources you choose, and shows them to you before you press Send.</p>
          <p className="mt-1.5">
            Nothing from other projects is sent, and each answer lists exactly what was sent. Groq does not keep your inputs by default but may keep logs for up to 30 days (you can opt out in
            Groq&apos;s Data Controls). Free limits are small (about 8,000 tokens a minute and 200,000 a day, shared by your Groq organisation). Conversations are kept only until you reload
            the page.
          </p>
          <p className="mt-1.5">
            Using the microphone button (or ⌘/Ctrl+Shift+V) sends that recording to Groq, on the same free tier, to produce a text transcript. Scholara never stores the recording itself, only the
            resulting text, which you can edit before sending.
          </p>
        </>
      )}
      <button type="button" onClick={onDismiss} className="mt-2 rounded-md border border-line px-2.5 py-1 text-[11px] font-medium text-fg hover:border-accent/50">
        Got it
      </button>
    </section>
  );
}

export default function AIChatPanel(p: AIChatPanelProps) {
  const chat = useAiChat(p);
  const [input, setInput] = useState("");
  const [scope, setScope] = useState<ChatScope>("document");
  const [mode, setMode] = useState<Mode>("ask");
  const [writes, setWrites] = useState(0);
  const noticeSeen = useSyncExternalStore(subscribeNotice, readNoticeSeen, () => true);
  const endRef = useRef<HTMLDivElement>(null);
  // A hidden panel loses its scroll offset: remember it while shown and put it back when the tab returns (M4-C plan 8.6).
  const listRef = useRef<HTMLDivElement>(null);
  const savedScroll = useRef(0);
  const active = p.active !== false;
  useLayoutEffect(() => {
    if (active && listRef.current) listRef.current.scrollTop = savedScroll.current;
  }, [active]);

  const pendingText = chat.pending?.answer.text;
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [chat.thread.length, pendingText, chat.pending?.answer.phase]);

  const av = chat.availability;
  const off = av.state === "off";
  const noSelection = scope === "selection" && !p.selectionText;
  const blocked = off || av.state === "denied" || !p.documentId || noSelection || chat.cooldown > 0 || chat.busy;

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const voice = useVoiceInput({
    onTranscript: (text) => setInput((cur) => appendTranscript(cur, text)),
    inputRef: textareaRef,
    disabled: off || mode !== "ask" || !active,
  });

  /** Why Send to Groq is unavailable in Synthesize mode (shown in the preflight). */
  const synthesisBlock = off
    ? "AI is off on this server."
    : av.state === "denied"
      ? av.message
      : !p.documentId
        ? "Open a document first."
        : chat.cooldown > 0
          ? `Groq's free-tier limit was reached. You can send again in ${chat.cooldown} s.`
          : null;

  /** E1: inserts a finished answer with real citations, marked AI-assisted. One click, one undo step. */
  const insertAnswer = (m: { text: string; citations: Parameters<typeof planInsertion>[0]["citations"]; sections?: Parameters<typeof planInsertion>[0]["sections"] }) => (): string => {
    const live = new Set(p.library.sources.filter((s) => s.deletedAt === undefined).map((s) => s.id));
    const plan = planInsertion(m, (id) => live.has(id));
    if (plan.content.length === 0) return "There is nothing to insert.";
    if (!p.write.insertContent(plan.content)) return "Open a document to insert into.";
    setWrites((w) => w + 1);
    return `Inserted after the current paragraph, marked as AI-assisted: ${plan.linked} citation${plan.linked === 1 ? "" : "s"} linked to your sources${plan.unlinked > 0 ? `, ${plan.unlinked} written as plain text because ${plan.unlinked === 1 ? "it has" : "they have"} no source` : ""}. Undo removes it.`;
  };

  const send = async (raw: string) => {
    if (!raw.trim() || blocked) return;
    setInput("");
    let restore: string | null;
    try {
      restore = await chat.send(raw, scope);
    } catch {
      restore = raw; // never lose the question
    }
    if (restore) setInput((cur) => cur || restore);
  };

  const empty = chat.thread.length === 0 && !chat.pending;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={listRef} onScroll={(e) => { if (active) savedScroll.current = e.currentTarget.scrollTop; }} className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3" aria-live="polite">
        <SemanticToggle />
        {chat.persistence.enabled && (
          <SavedConversations state={chat.persistence.state} history={chat.persistence.history} activeId={chat.activeConversationId} busy={chat.busy} onOpenList={chat.persistence.loadHistory} onOpen={chat.persistence.openConversation} onRetry={chat.persistence.retry} />
        )}
        {p.documentId && <AiAssistedList key={p.documentId} write={p.write} version={writes} />}
        {!noticeSeen && av.state !== "off" && <FirstUseNotice provider={av.state === "available" ? av.status.provider : null} onDismiss={dismissNotice} />}

        {!empty && p.documentTitle && (
          <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
            <span className="min-w-0 truncate">Conversation about “{p.documentTitle}”</span>
            <button type="button" onClick={chat.newConversation} disabled={chat.busy} className="shrink-0 rounded-md border border-line px-2 py-0.5 font-medium hover:border-accent/50 hover:text-fg disabled:opacity-50">
              New conversation
            </button>
          </div>
        )}

        {empty && (
          <div className="flex gap-2.5">
            <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent"><Bot size={14} /></span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] leading-relaxed text-fg">{WELCOME}</p>
              {!blocked && (
                <div className="mt-3 flex flex-col gap-1.5">
                  {SUGGESTED_QUESTIONS.map((q) => (
                    <button key={q} type="button" onClick={() => send(q)} className="rounded-lg border border-line px-3 py-2 text-left text-xs text-muted transition-colors hover:border-accent/50 hover:text-fg">{q}</button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {chat.thread.map(({ message: m, error, notSaved }) =>
          m.role === "user" ? (
            <div key={m.id} className="flex flex-col items-end gap-1">
              <div className="max-w-[88%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-elevated px-3.5 py-2.5 text-[13px] leading-relaxed text-fg">{m.text}</div>
              <span className="text-[10px] text-muted">{m.synthesis ? `Synthesis of ${m.synthesis.sourceIds.length} sources` : SCOPE_LABEL[m.scope ?? "document"]}{notSaved ? " · not saved" : ""}</span>
            </div>
          ) : (
            <AnswerView
              key={m.id}
              text={m.text}
              citations={m.citations}
              flags={m.flags}
              statements={m.statements}
              status={m.status}
              error={error}
              report={m.context?.report}
              usage={m.usage}
              origin={m.origin}
              sections={m.sections}
              synthesis={m.synthesis}
              onInsert={p.documentId && m.status !== "error" ? insertAnswer(m) : undefined}
              notSaved={notSaved}
              lib={p.library}
              nav={p.nav}
            />
          ),
        )}

        {chat.pending && (
          <AnswerView
            text={chat.pending.answer.text}
            citations={chat.pending.answer.citations}
            flags={chat.pending.answer.flags}
            statements={chat.pending.answer.statements}
            sections={chat.pending.answer.sections}
            phase={chat.pending.answer.phase}
            stalled={chat.stalled}
            lib={p.library}
            nav={p.nav}
          />
        )}
        <div ref={endRef} />
      </div>

      <form onSubmit={(e) => { e.preventDefault(); send(input); }} className="shrink-0 border-t border-line p-3">
        {off && <p role="status" className="mb-2 text-[11px] leading-relaxed text-amber-200">AI is off. Add GROQ_API_KEY to the server&apos;s .env.local (Groq free tier) and restart Scholara.</p>}
        {av.state === "denied" && <p role="status" className="mb-2 text-[11px] leading-relaxed text-amber-200">{av.message} The AI Chat panel cannot send the local access token (SCHOLARA_AI_TOKEN).</p>}
        {chat.cooldown > 0 && <p role="status" className="mb-2 text-[11px] leading-relaxed text-amber-200">Groq&apos;s free-tier limit was reached. You can ask again in {chat.cooldown} s.</p>}
        {chat.busyElsewhere && <p role="status" className="mb-2 text-[11px] text-muted">Answering a question in another document…</p>}
        <div role="group" aria-label="Mode" className="mb-2 mr-2 inline-flex rounded-md border border-line p-0.5">
          {MODES.map(([v, label]) => (
            <button key={v} type="button" aria-pressed={mode === v} data-mode={v} onClick={() => setMode(v)} className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${mode === v ? "bg-elevated text-fg" : "text-muted hover:text-fg"}`}>
              {label}
            </button>
          ))}
        </div>
        {mode === "synthesize" && (
          <SynthesisComposer
            key={p.documentId ?? "none"}
            loadSources={chat.synthesisSources}
            prepare={chat.prepareSynthesis}
            send={chat.sendSynthesis}
            blockedReason={synthesisBlock}
            busy={chat.busy}
            documentId={p.documentId}
          />
        )}
        {mode === "find" && <EvidenceFinder getSnapshot={p.getSnapshot} getSelection={p.getSelection} write={p.write} nav={p.nav} documentOpen={!!p.documentId} documentId={p.documentId} />}
        {mode === "ask" && (
          <>
        <div role="radiogroup" aria-label="Question scope" className="mb-2 inline-flex rounded-md border border-line p-0.5">
          {SCOPES.map(([v, label]) => (
            <button key={v} type="button" role="radio" aria-checked={scope === v} onClick={() => setScope(v)} className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${scope === v ? "bg-elevated text-fg" : "text-muted hover:text-fg"}`}>
              {label}
            </button>
          ))}
        </div>
        {scope === "selection" && (
          <p className="mb-2 line-clamp-2 text-[11px] text-muted">
            {p.selectionText ? <>“{p.selectionText}”</> : "Select text in the editor to ask about it."}
          </p>
        )}
        {scope === "project" && <p className="mb-2 text-[11px] text-muted">Searches every document in this project and its research.</p>}
        {voice.error && (
          <p role="status" className="mb-2 flex items-center justify-between gap-2 text-[11px] leading-relaxed text-amber-200">
            <span>{voice.error}</span>
            <button type="button" onClick={voice.dismissError} className="shrink-0 text-muted hover:text-fg" aria-label="Dismiss">
              <X size={12} />
            </button>
          </p>
        )}
        <div className="flex items-end gap-2 rounded-xl border border-line bg-surface p-2 focus-within:border-accent/60">
          {voice.state === "recording" ? (
            <div className="flex flex-1 items-center gap-2 px-1.5 py-1.5">
              <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-red-400" aria-hidden />
              <span className="shrink-0 text-[12px] tabular-nums text-muted">{timer(voice.seconds)}</span>
              <span className="flex flex-1 items-center gap-0.5" aria-hidden>
                {[0.5, 1, 0.75, 1, 0.6].map((factor, i) => (
                  <span key={i} className="w-0.5 rounded-full bg-accent transition-[height] duration-100" style={{ height: `${4 + voice.level * 16 * factor}px` }} />
                ))}
              </span>
              <span className="text-[11px] text-muted">Listening…</span>
            </div>
          ) : voice.state === "processing" ? (
            <div className="flex flex-1 items-center gap-2 px-1.5 py-1.5 text-[13px] text-muted">
              <Loader2 size={14} className="animate-spin" />
              Transcribing…
            </div>
          ) : (
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(input); } }}
              rows={1}
              maxLength={4000}
              placeholder="Ask about your research…"
              aria-label="Message"
              className="max-h-28 min-h-8 flex-1 resize-none bg-transparent px-1.5 py-1.5 text-[13px] text-fg outline-none placeholder:text-muted/70"
            />
          )}
          {voice.state === "recording" && (
            <button type="button" aria-label="Cancel recording" onClick={voice.cancel} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-fg">
              <X size={14} />
            </button>
          )}
          {voice.state === "recording" ? (
            <button type="button" aria-label="Stop recording" onClick={voice.toggle} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-strong text-accent-ink transition-colors hover:bg-accent-strong/90">
              <Square size={14} />
            </button>
          ) : voice.state === "processing" ? null : (
            <>
              {voice.supported && !off && (
                <button type="button" aria-label="Voice input" title="Voice input (⌘/Ctrl+Shift+V)" onClick={voice.toggle} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-fg">
                  <Mic size={16} />
                </button>
              )}
              {chat.busy ? (
                <button type="button" aria-label="Stop" onClick={chat.stop} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-elevated text-fg transition-colors hover:bg-elevated/80">
                  <Square size={14} />
                </button>
              ) : (
                <button type="submit" aria-label="Send" disabled={!input.trim() || blocked} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-strong text-accent-ink transition-colors hover:bg-accent-strong/90 disabled:bg-elevated disabled:text-muted">
                  <ArrowUp size={16} />
                </button>
              )}
            </>
          )}
        </div>
          </>
        )}
      </form>
    </div>
  );
}
