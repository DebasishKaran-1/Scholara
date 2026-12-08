"use client";
import { ArrowUp, Bot } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import Collapsible from "@/components/ui/Collapsible";
import { FALLBACK_REPLY, MOCK_REPLIES, SUGGESTED_QUESTIONS, WELCOME_MESSAGE } from "@/lib/mock-data";
import type { ChatMessage, ChatScope, Source } from "@/lib/types";

interface Props {
  sources: Source[];
  selectionText: string;
  onCitationClick: (id: string) => void;
}

function RichText({ text, onCite }: { text: string; onCite: (id: string) => void }) {
  return (
    <>
      {text.split(/(\[S\d+\])/g).map((part, i) => {
        const m = part.match(/^\[(S\d+)\]$/);
        return m ? (
          <button key={i} type="button" onClick={() => onCite(m[1])} className="mx-0.5 rounded bg-accent-soft px-1 py-px align-baseline text-[11px] font-medium text-accent hover:bg-accent/25">
            {part}
          </button>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        );
      })}
    </>
  );
}

export default function AIChatPanel({ sources, selectionText, onCitationClick }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([WELCOME_MESSAGE]);
  const [input, setInput] = useState("");
  const [scope, setScope] = useState<ChatScope>("document");
  const [thinking, setThinking] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => endRef.current?.scrollIntoView({ block: "end" }), [messages, thinking]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const sourceById = (id: string) => sources.find((s) => s.id === id);
  const noSelection = scope === "selection" && !selectionText;

  const send = (raw: string) => {
    const q = raw.trim();
    if (!q || thinking) return;
    setMessages((m) => [...m, { id: crypto.randomUUID(), role: "user", content: q, scope }]);
    setInput("");
    setThinking(true);
    const lower = q.toLowerCase();
    const reply = MOCK_REPLIES.find((r) => r.keywords.some((k) => lower.includes(k))) ?? FALLBACK_REPLY;
    timer.current = setTimeout(() => {
      setMessages((m) => [...m, { id: crypto.randomUUID(), role: "assistant", content: reply.content, cited: reply.cited, retrieved: reply.retrieved }]);
      setThinking(false);
    }, 900);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3" aria-live="polite">
        {messages.map((m) =>
          m.role === "user" ? (
            <div key={m.id} className="flex flex-col items-end gap-1">
              <div className="max-w-[88%] rounded-2xl rounded-br-sm bg-elevated px-3.5 py-2.5 text-[13px] leading-relaxed text-fg">{m.content}</div>
              <span className="text-[10px] text-muted">{m.scope === "selection" ? "Selected text" : "This document"}</span>
            </div>
          ) : (
            <div key={m.id} className="flex gap-2.5">
              <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent"><Bot size={14} /></span>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] leading-relaxed text-fg"><RichText text={m.content} onCite={onCitationClick} /></p>
                {m.id === WELCOME_MESSAGE.id && messages.length === 1 && (
                  <div className="mt-3 flex flex-col gap-1.5">
                    {SUGGESTED_QUESTIONS.map((q) => (
                      <button key={q} type="button" onClick={() => send(q)} className="rounded-lg border border-line px-3 py-2 text-left text-xs text-muted transition-colors hover:border-accent/50 hover:text-fg">{q}</button>
                    ))}
                  </div>
                )}
                {m.cited && (
                  <Collapsible title="Sources cited" count={m.cited.length}>
                    {m.cited.map((id) => {
                      const s = sourceById(id);
                      return (
                        <button key={id} type="button" onClick={() => onCitationClick(id)} className="block w-full rounded-md border border-line bg-surface p-2 text-left hover:border-accent/50">
                          <span className="text-[11px] font-medium text-accent">{id}</span>
                          <span className="ml-2 text-xs text-fg">{s ? s.title : "Source removed"}</span>
                          {s && <span className="block text-[11px] text-muted">{s.authors[0]?.family ?? "Unknown"} et al., {s.year ?? "n.d."}</span>}
                        </button>
                      );
                    })}
                  </Collapsible>
                )}
                {m.retrieved && (
                  <Collapsible title="Other passages retrieved" count={m.retrieved.length}>
                    {m.retrieved.map((r, i) => (
                      <div key={i} className="rounded-md border border-line bg-surface p-2">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-medium text-accent">{r.sourceId} · {r.section}</span>
                          <span className="text-muted">{Math.round(r.score * 100)}% match</span>
                        </div>
                        <p className="mt-1 text-xs italic leading-relaxed text-muted">{r.excerpt}</p>
                      </div>
                    ))}
                  </Collapsible>
                )}
              </div>
            </div>
          ),
        )}
        {thinking && (
          <div className="flex items-center gap-2.5 text-xs text-muted" role="status">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent-soft text-accent"><Bot size={14} /></span>
            Searching sources…
          </div>
        )}
        <div ref={endRef} />
      </div>

      <form onSubmit={(e) => { e.preventDefault(); send(input); }} className="shrink-0 border-t border-line p-3">
        <div role="radiogroup" aria-label="Question scope" className="mb-2 inline-flex rounded-md border border-line p-0.5">
          {([["document", "This document"], ["selection", "Selected text"]] as const).map(([v, label]) => (
            <button key={v} type="button" role="radio" aria-checked={scope === v} onClick={() => setScope(v)} className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${scope === v ? "bg-elevated text-fg" : "text-muted hover:text-fg"}`}>
              {label}
            </button>
          ))}
        </div>
        {scope === "selection" && (
          <p className="mb-2 line-clamp-2 text-[11px] text-muted">
            {selectionText ? <>“{selectionText}”</> : "Select text in the editor to ask about it."}
          </p>
        )}
        <div className="flex items-end gap-2 rounded-xl border border-line bg-surface p-2 focus-within:border-accent/60">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (!noSelection) send(input); } }}
            rows={1}
            placeholder="Ask about your research…"
            aria-label="Message"
            className="max-h-28 min-h-8 flex-1 resize-none bg-transparent px-1.5 py-1.5 text-[13px] text-fg outline-none placeholder:text-muted/70"
          />
          <button type="submit" aria-label="Send" disabled={!input.trim() || thinking || noSelection} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-strong text-white transition-colors hover:bg-accent-strong/90 disabled:bg-elevated disabled:text-muted">
            <ArrowUp size={16} />
          </button>
        </div>
      </form>
    </div>
  );
}
