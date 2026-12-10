"use client";
import { Bot, Info } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import Collapsible from "@/components/ui/Collapsible";
import type { AnswerError, AnswerPhase } from "@/lib/ai/client/chat-state";
import type { ContextReport as Report, MessageStatus, StoredCitation, StoredMessage, StoredStatement } from "@/lib/ai/conversation";
import { checkLine, chipChecks, countsLine, DISCLAIMER, groundingCounts, groupTag, TAG_TEXT, TAG_TITLE } from "@/lib/ai/grounding/display";
import type { FinishReason, FlagReason } from "@/lib/ai/types";
import { type ChatLibrary, type ChatNav, KIND_LABEL, openRef, refState, STATE_NOTE } from "./citation-view";
import ContextReport from "./ContextReport";
import EvidenceCard from "./EvidenceCard";

/**
 * One assistant message (M4-B plan §7.2, §8): the AI's words with inline citation chips at the cited positions, flags
 * for unverifiable references, the answer's status, the cited records ("Sources cited") and the context report.
 * A message Scholara wrote itself (B-D3) is shown as Scholara's, never as an AI answer.
 */

export interface AnswerViewProps {
  text: string;
  citations: readonly StoredCitation[];
  flags?: StoredMessage["flags"];
  /** M4-C statements. Absent on an answer recorded before statement-level checks (rendered the M4-B way, with a note). */
  statements?: readonly StoredStatement[];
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
  free_text_reference: "The AI wrote this reference itself. Scholara has not checked it against your library.",
  free_text_page: "The AI wrote this page number itself. Scholara has not checked it. Page numbers are only taken from citation chips.",
};

function CitationChip({ c, lib, nav, onSnapshot, onCard }: { c: StoredCitation; lib: ChatLibrary; nav: ChatNav; onSnapshot: (c: StoredCitation) => void; onCard?: (c: StoredCitation) => void }) {
  const state = refState(c.ref, lib);
  const note = STATE_NOTE[state];
  return (
    <>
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
    {onCard && (
      <button type="button" data-passage-button={c.marker} aria-label={`Show the passage cited as ${c.label}`} title="Show the passage as it was sent" onClick={() => onCard(c)} className="mr-0.5 rounded px-1 py-px align-baseline text-[11px] text-muted hover:text-fg">
        passage
      </button>
    )}
    </>
  );
}

type Flags = NonNullable<StoredMessage["flags"]>;

/** Splits the text at the citation and flag positions (the M4-B rendering, also used for an answer without statements). */
function plainMarks(citations: readonly StoredCitation[], flags: Flags, lib: ChatLibrary, nav: ChatNav, onSnapshot: (c: StoredCitation) => void, onCard?: (c: StoredCitation) => void) {
  return [
    ...citations.map((c, i) => ({ at: c.at, node: <CitationChip key={`c${i}`} c={c} lib={lib} nav={nav} onSnapshot={onSnapshot} onCard={onCard} /> })),
    ...flags.map((f, i) => ({
      at: f.at,
      node: (
        <span key={`f${i}`} data-flag-chip title={FLAG_TEXT[f.reason]} className="mx-0.5 rounded bg-amber-400/15 px-1 py-px align-baseline text-[11px] text-amber-200">
          {TAG_TEXT.notChecked}
        </span>
      ),
    })),
  ];
}

function interleave(text: string, from: number, to: number, marks: { at: number; node: ReactNode }[], keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = from;
  for (const m of marks) {
    const at = Math.max(last, Math.min(to, m.at));
    if (at > last) out.push(<Fragment key={`${keyBase}t${last}`}>{text.slice(last, at)}</Fragment>);
    out.push(m.node);
    last = at;
  }
  if (last < to) out.push(<Fragment key={`${keyBase}t${last}`}>{text.slice(last, to)}</Fragment>);
  return out;
}

function Body({ text, citations, flags, lib, nav, onSnapshot }: { text: string; citations: readonly StoredCitation[]; flags: Flags; lib: ChatLibrary; nav: ChatNav; onSnapshot: (c: StoredCitation) => void }) {
  const marks = plainMarks(citations, flags, lib, nav, onSnapshot).sort((a, b) => a.at - b.at);
  return <>{interleave(text, 0, text.length, marks, "")}</>;
}

const CLASS_STYLE: Record<StoredStatement["cls"], string> = {
  cited: "underline decoration-accent/60 decoration-solid underline-offset-4",
  cited_group: "underline decoration-accent/60 decoration-dashed underline-offset-4",
  interpretation: "",
  uncited: "",
};

/** The answer as statements: each statement is a span carrying its class; tags and result chips follow it (plan 8.1, 8.2). */
function StatementBody({ text, statements, citations, flags, lib, nav, onSnapshot, onCard }: { text: string; statements: readonly StoredStatement[]; citations: readonly StoredCitation[]; flags: Flags; lib: ChatLibrary; nav: ChatNav; onSnapshot: (c: StoredCitation) => void; onCard: (c: StoredCitation, s?: StoredStatement) => void }) {
  const all = plainMarks(citations, flags, lib, nav, onSnapshot).map((m, i) => ({ ...m, i }));
  const sorted = [...statements].sort((a, b) => a.from - b.from);
  const used = new Set<number>();
  const take = (lo: number, hi: number, inclusiveHi: boolean) =>
    all.filter((m) => !used.has(m.i) && m.at >= lo && (inclusiveHi ? m.at <= hi : m.at < hi)).map((m) => (used.add(m.i), m)).sort((a, b) => a.at - b.at);
  const out: ReactNode[] = [];
  let prev = 0;
  sorted.forEach((st, k) => {
    const from = Math.max(prev, Math.min(text.length, st.from));
    const to = Math.max(from, Math.min(text.length, st.to));
    if (from > prev) out.push(...interleave(text, prev, from, take(prev, from, false), `g${k}`));
    const inside = take(from, to, true);
    // A statement's passage buttons open the card for its first cited marker.
    const cites = st.markers.map((m) => citations.find((c) => c.marker === m)).filter((c): c is StoredCitation => !!c);
    out.push(
      <span key={`s${k}`} data-statement={st.cls} data-statement-index={k} className={CLASS_STYLE[st.cls]}>
        {interleave(text, from, to, inside, `s${k}`)}
      </span>,
    );
    if (st.cls === "cited_group") out.push(<span key={`gt${k}`} data-group-tag title={TAG_TITLE.cited_group} className="mx-0.5 rounded bg-elevated px-1 py-px align-baseline text-[11px] text-muted">{groupTag(st.sentences)}</span>);
    if (st.cls === "interpretation") out.push(<span key={`it${k}`} data-interpretation-tag title={TAG_TITLE.interpretation} className="mx-0.5 rounded bg-elevated px-1 py-px align-baseline text-[11px] text-muted">{TAG_TEXT.interpretation}</span>);
    if (st.mayStateFact) out.push(<span key={`ft${k}`} data-fact-flag title={TAG_TITLE.fact} className="mx-0.5 rounded bg-amber-400/15 px-1 py-px align-baseline text-[11px] text-amber-200">{TAG_TEXT.fact}</span>);
    for (const [j, ck] of chipChecks(st).entries())
      out.push(<span key={`ck${k}-${j}`} data-check-chip={ck.code} title={ck.text} className="mx-0.5 rounded bg-amber-400/15 px-1 py-px align-baseline text-[11px] text-amber-200">{checkLine(ck.code)}</span>);
    if (cites[0]) out.push(<button key={`pb${k}`} type="button" data-passage-button={cites[0].marker} aria-label={`Show the passage cited as ${cites[0].label}`} title="Show the passage as it was sent" onClick={() => onCard(cites[0], st)} className="mr-0.5 rounded px-1 py-px align-baseline text-[11px] text-muted hover:text-fg">passage</button>);
    prev = to;
  });
  if (prev < text.length) out.push(...interleave(text, prev, text.length, take(prev, text.length, true), "tail"));
  // Anything positioned beyond the statements (for example a flag in an unfinished sentence) still appears.
  const rest = all.filter((m) => !used.has(m.i));
  if (rest.length) out.push(...rest.map((m) => m.node));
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
  const [card, setCard] = useState<{ c: StoredCitation; s?: StoredStatement } | null>(null);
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
            {p.statements && p.statements.length > 0 ? (
              <StatementBody text={p.text} statements={p.statements} citations={p.citations} flags={p.flags ?? []} lib={p.lib} nav={p.nav} onSnapshot={setSnapshot} onCard={(c, s) => setCard({ c, s })} />
            ) : (
              <Body text={p.text} citations={p.citations} flags={p.flags ?? []} lib={p.lib} nav={p.nav} onSnapshot={setSnapshot} />
            )}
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

        {card && <EvidenceCard c={card.c} statement={card.s} lib={p.lib} nav={p.nav} onClose={() => setCard(null)} />}

        {!local && !streaming && p.text && (
          <div data-grounding-note className="mt-1.5 space-y-0.5 text-[11px] text-muted">
            <p>Interpretation by AI. Check the cited passages.</p>
            {p.statements && p.statements.length > 0 && <p data-grounding-counts>{countsLine(groundingCounts(p.statements))}</p>}
            {p.statements === undefined && p.status !== undefined && <p data-legacy-note>Recorded before statement-level checks.</p>}
            <p>{DISCLAIMER}</p>
          </div>
        )}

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
