"use client";
import { Bot, Info } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import Collapsible from "@/components/ui/Collapsible";
import type { AnswerError, AnswerPhase } from "@/lib/ai/client/chat-state";
import type { ContextReport as Report, MessageStatus, StoredCitation, StoredMessage } from "@/lib/ai/conversation";
import type { FinishReason, FlagReason } from "@/lib/ai/types";
import { type ChatLibrary, type ChatNav, KIND_LABEL, openRef, refState, STATE_NOTE } from "./citation-view";
import ContextReport from "./ContextReport";

/**
 * One assistant message (M4-B plan §7.2, §8): the AI's words with inline citation chips at the cited positions, flags
 * for unverifiable references, the answer's status, the cited records ("Sources cited") and the context report.
 * A message Scholara wrote itself (B-D3) is shown as Scholara's, never as an AI answer.
 */

export interface AnswerViewProps {
  text: string;
  citations: readonly StoredCitation[];
  flags?: StoredMessage["flags"];
  status?: MessageStatus;
  finish?: FinishReason;
  error?: AnswerError;
  report?: Report;
  usage?: StoredMessage["usage"];
  origin?: StoredMessage["origin"];
  notSaved?: string;
  phase?: AnswerPhase;
  stalled?: boolean;
  lib: ChatLibrary;
  nav: ChatNav;
}

const FLAG_TEXT: Record<FlagReason, string> = {
  unknown_marker: "The AI cited a passage that was not sent. It was removed.",
  malformed_marker: "The AI wrote a malformed citation. It was removed.",
  free_text_reference: "The AI wrote this reference itself. It is not verified against your library.",
  free_text_page: "The AI wrote this page number itself. Page numbers are only verified on citation chips.",
};

function CitationChip({ c, lib, nav, onSnapshot }: { c: StoredCitation; lib: ChatLibrary; nav: ChatNav; onSnapshot: (c: StoredCitation) => void }) {
  const state = refState(c.ref, lib);
  const note = STATE_NOTE[state];
  return (
    <button
      type="button"
      data-citation-chip={c.marker}
      title={`${KIND_LABEL[c.kind]}: ${c.label}${note ? ` (${note})` : ""}`}
      onClick={() => {
        if (!openRef(c.kind, c.ref, c.quote, lib, nav)) onSnapshot(c);
      }}
      className={`mx-0.5 inline max-w-full rounded px-1 py-px align-baseline text-[11px] font-medium ${state === "ok" ? "bg-accent-soft text-accent hover:bg-accent/25" : "bg-amber-400/15 text-amber-200"}`}
    >
      {c.label}
      {note && ` · ${note}`}
    </button>
  );
}

/** Splits the text at the citation and flag positions. */
function Body({ text, citations, flags, lib, nav, onSnapshot }: { text: string; citations: readonly StoredCitation[]; flags: NonNullable<StoredMessage["flags"]>; lib: ChatLibrary; nav: ChatNav; onSnapshot: (c: StoredCitation) => void }) {
  const marks: { at: number; node: ReactNode }[] = [
    ...citations.map((c, i) => ({ at: c.at, node: <CitationChip key={`c${i}`} c={c} lib={lib} nav={nav} onSnapshot={onSnapshot} /> })),
    ...flags.map((f, i) => ({
      at: f.at,
      node: (
        <span key={`f${i}`} title={FLAG_TEXT[f.reason]} className="mx-0.5 rounded bg-amber-400/15 px-1 py-px align-baseline text-[11px] text-amber-200">
          unverified
        </span>
      ),
    })),
  ].sort((a, b) => a.at - b.at);
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of marks) {
    const at = Math.max(last, Math.min(text.length, m.at));
    if (at > last) out.push(<Fragment key={`t${last}`}>{text.slice(last, at)}</Fragment>);
    out.push(m.node);
    last = at;
  }
  if (last < text.length) out.push(<Fragment key={`t${last}`}>{text.slice(last)}</Fragment>);
  return <>{out}</>;
}

function statusLine(p: AnswerViewProps): string | null {
  if (p.phase && p.phase !== "finished") return null;
  if (p.status === "stopped") return "Stopped. The text so far is kept.";
  if (p.finish === "length") return "Answer cut short at the free-tier output limit.";
  if (p.status === "incomplete") return p.error?.message ?? "The answer ended before it was finished. The text so far is kept.";
  return null;
}

export default function AnswerView(p: AnswerViewProps) {
  const [snapshot, setSnapshot] = useState<StoredCitation | null>(null);
  const local = p.origin === "local";
  const streaming = p.phase !== undefined && p.phase !== "finished";
  const cited = new Map<string, StoredCitation>();
  for (const c of p.citations) if (!cited.has(c.marker)) cited.set(c.marker, c);
  const line = statusLine(p);

  return (
    <div className="flex gap-2.5" data-answer={local ? "local" : "ai"}>
      <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${local ? "bg-elevated text-muted" : "bg-accent-soft text-accent"}`}>
        {local ? <Info size={14} aria-hidden /> : <Bot size={14} aria-hidden />}
      </span>
      <div className="min-w-0 flex-1">
        {local && <p className="mb-1 text-[11px] font-medium text-muted">Scholara · not an AI answer</p>}

        {streaming && !p.text && (
          <p role="status" className="text-xs text-muted">
            {p.phase === "gathering" ? "Gathering research…" : "Thinking…"}
          </p>
        )}

        {p.text && (
          <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-fg">
            <Body text={p.text} citations={p.citations} flags={p.flags ?? []} lib={p.lib} nav={p.nav} onSnapshot={setSnapshot} />
          </p>
        )}

        {streaming && p.stalled && <p role="status" className="mt-1 text-[11px] text-muted">Still working… The free tier can be slow. You can stop at any time.</p>}

        {p.status === "error" && p.error && (
          <p role="alert" className="mt-1 rounded-md border border-red-400/40 bg-red-400/5 px-2 py-1.5 text-xs leading-relaxed text-red-200">
            {p.error.message}
          </p>
        )}
        {line && <p className="mt-1 text-[11px] text-amber-200">{line}</p>}
        {p.notSaved && <p className="mt-1 text-[11px] text-amber-200">Not saved: {p.notSaved}</p>}

        {snapshot && (
          <div className="mt-2 rounded-md border border-line bg-surface p-2 text-xs" role="note">
            <p className="text-[11px] font-medium text-fg">
              {snapshot.label}
              {STATE_NOTE[refState(snapshot.ref, p.lib)] && <span className="text-amber-200"> · {STATE_NOTE[refState(snapshot.ref, p.lib)]}</span>}
            </p>
            <p className="mt-1 italic leading-relaxed text-muted">{snapshot.quote || "No snapshot of this passage is available."}</p>
            <p className="mt-1 text-[11px] text-muted">The text as it was sent with the question.</p>
            <button type="button" onClick={() => setSnapshot(null)} className="mt-1 text-[11px] text-accent hover:underline">Close</button>
          </div>
        )}

        {!local && !streaming && p.text && <p className="mt-1.5 text-[11px] text-muted">Interpretation by AI. Check the cited passages.</p>}

        {!local && cited.size > 0 && (
          <Collapsible title="Sources cited" count={cited.size}>
            <ul className="space-y-1.5">
              {[...cited.values()].map((c) => {
                const state = refState(c.ref, p.lib);
                return (
                  <li key={c.marker}>
                    <button
                      type="button"
                      onClick={() => {
                        if (!openRef(c.kind, c.ref, c.quote, p.lib, p.nav)) setSnapshot(c);
                      }}
                      className="block w-full rounded-md border border-line bg-surface p-2 text-left hover:border-accent/50"
                    >
                      <span className="text-[11px] font-medium text-accent">{c.label}</span>
                      <span className="ml-2 text-[11px] text-muted">{KIND_LABEL[c.kind]}</span>
                      {state !== "ok" && <span className="block text-[11px] text-amber-200">{STATE_NOTE[state]}</span>}
                      {c.quote && <span className="mt-1 line-clamp-3 block text-xs italic leading-relaxed text-muted">{c.quote}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          </Collapsible>
        )}

        {p.report && !streaming && <ContextReport report={p.report} cited={new Set(cited.keys())} usage={p.usage} lib={p.lib} nav={p.nav} />}
      </div>
    </div>
  );
}
