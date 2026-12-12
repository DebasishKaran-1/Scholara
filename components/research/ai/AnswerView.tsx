"use client";
import { Bot, Info } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import Collapsible from "@/components/ui/Collapsible";
import type { AnswerError, AnswerPhase } from "@/lib/ai/client/chat-state";
import type { ContextReport as Report, MessageStatus, StoredCitation, StoredMessage, StoredSection, StoredStatement } from "@/lib/ai/conversation";
import { checkLine, chipChecks, countsLine, DISCLAIMER, groundingCounts, groupTag, TAG_CLASS, TAG_TEXT, TAG_TITLE } from "@/lib/ai/grounding/display";
import { STRUCTURE_NOTE_TEXT, type StructureNoteCode, structureNotes } from "@/lib/ai/synthesis/structure";
import type { FinishReason, FlagReason } from "@/lib/ai/types";
import { type ChatLibrary, type ChatNav, KIND_LABEL, openRef, refState, STATE_NOTE } from "./citation-view";
import ContextReport from "./ContextReport";
import EvidenceCard from "./EvidenceCard";
import { SectionHeader, SynthesisFooter } from "./SynthesisView";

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
  /** M4-D: section headings of a synthesis, and what it was asked for. Absent on every chat answer. */
  sections?: readonly StoredSection[];
  synthesis?: StoredMessage["synthesis"];
  /** M4-E E1: inserts this answer into the open document and returns a sentence describing the result. Absent when no document is open. */
  onInsert?: () => string;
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
      className={`mx-0.5 inline max-w-full rounded px-1 py-px align-baseline text-[11px] font-medium ${state === "ok" ? "bg-accent-soft text-accent hover:bg-accent/25" : "border border-amber-400/25 bg-amber-400/[0.06] text-amber-300/90"}`}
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
        <span key={`f${i}`} data-flag-chip title={FLAG_TEXT[f.reason]} className={TAG_CLASS.warn}>
          {TAG_TEXT.notChecked}
        </span>
      ),
    })),
  ];
}

/**
 * Inline formatting for a leaf run of plain text (no citation chip or tag inside it): collapses a single line break into
 * a space, so a sentence the model wrapped onto its own line reads as one flowing sentence, and renders markdown's
 * `**bold**` / `*italic*` as real emphasis instead of showing the asterisks. This only changes how a slice of text is
 * drawn — it runs after every statement/citation offset has already been used to cut the slice, so it never shifts them.
 */
function renderRun(raw: string, keyBase: string): ReactNode[] {
  const collapsed = raw.replace(/\s*\n\s*/g, " ");
  const out: ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(collapsed))) {
    if (m.index > last) out.push(<Fragment key={`${keyBase}t${i++}`}>{collapsed.slice(last, m.index)}</Fragment>);
    if (m[1] !== undefined) out.push(<strong key={`${keyBase}b${i++}`} className="font-semibold text-fg">{m[1]}</strong>);
    else out.push(<em key={`${keyBase}i${i++}`}>{m[2]}</em>);
    last = re.lastIndex;
  }
  if (last < collapsed.length || out.length === 0) out.push(<Fragment key={`${keyBase}t${i++}`}>{collapsed.slice(last)}</Fragment>);
  return out;
}

function interleave(text: string, from: number, to: number, marks: { at: number; node: ReactNode }[], keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = from;
  for (const m of marks) {
    const at = Math.max(last, Math.min(to, m.at));
    if (at > last) out.push(...renderRun(text.slice(last, at), `${keyBase}t${last}`));
    out.push(m.node);
    last = at;
  }
  if (last < to) out.push(...renderRun(text.slice(last, to), `${keyBase}t${last}`));
  return out;
}

function Body({ text, citations, flags, lib, nav, onSnapshot }: { text: string; citations: readonly StoredCitation[]; flags: Flags; lib: ChatLibrary; nav: ChatNav; onSnapshot: (c: StoredCitation) => void }) {
  const marks = plainMarks(citations, flags, lib, nav, onSnapshot).sort((a, b) => a.at - b.at);
  return <>{interleave(text, 0, text.length, marks, "")}</>;
}

/**
 * A statement's class is still carried as `data-statement` for anything that needs it, but it no longer underlines the
 * prose itself: the citation chip right after a cited statement, and the tag after an uncited one, already say which is
 * which, so the text underneath can read as plain, undecorated prose.
 */
const CLASS_STYLE: Record<StoredStatement["cls"], string> = {
  cited: "",
  cited_group: "",
  interpretation: "",
  uncited: "",
};

/** The answer as statements: each statement is a span carrying its class; tags and result chips follow it (plan 8.1, 8.2). */
function StatementBody({ text, statements, citations, flags, lib, nav, onSnapshot, onCard, base = 0, notes, perMarker = false }: { text: string; statements: readonly StoredStatement[]; citations: readonly StoredCitation[]; flags: Flags; lib: ChatLibrary; nav: ChatNav; onSnapshot: (c: StoredCitation) => void; onCard: (c: StoredCitation, s?: StoredStatement) => void; base?: number; notes?: ReadonlyMap<number, readonly StructureNoteCode[]>; perMarker?: boolean }) {
  // `perMarker` (synthesis, plan C5): every citation chip has its own passage button, so a statement-level button is not added.
  const all = plainMarks(citations, flags, lib, nav, onSnapshot, perMarker ? (c) => onCard(c, statements.find((st) => st.markers.includes(c.marker))) : undefined).map((m, i) => ({ ...m, i }));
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
    if (st.cls === "cited_group") out.push(<span key={`gt${k}`} data-group-tag title={TAG_TITLE.cited_group} className={TAG_CLASS.muted}>{groupTag(st.sentences)}</span>);
    if (st.cls === "interpretation") out.push(<span key={`it${k}`} data-interpretation-tag title={TAG_TITLE.interpretation} className={TAG_CLASS.muted}>{TAG_TEXT.interpretation}</span>);
    if (st.mayStateFact) out.push(<span key={`ft${k}`} data-fact-flag title={TAG_TITLE.fact} className={TAG_CLASS.warn}>{TAG_TEXT.fact}</span>);
    for (const [j, ck] of chipChecks(st).entries())
      out.push(<span key={`ck${k}-${j}`} data-check-chip={ck.code} title={ck.text} className={TAG_CLASS.warn}>{checkLine(ck.code)}</span>);
    for (const code of notes?.get(st.from + base) ?? [])
      out.push(<span key={`sn${k}-${code}`} data-structure-note={code} className={TAG_CLASS.warn}>{STRUCTURE_NOTE_TEXT[code]}</span>);
    if (cites[0] && !perMarker) out.push(<button key={`pb${k}`} type="button" data-passage-button={cites[0].marker} aria-label={`Show the passage cited as ${cites[0].label}`} title="Show the passage as it was sent" onClick={() => onCard(cites[0], st)} className="mr-0.5 rounded px-1 py-px align-baseline text-[11px] text-muted hover:text-fg">passage</button>);
    prev = to;
  });
  if (prev < text.length) out.push(...interleave(text, prev, text.length, take(prev, text.length, true), "tail"));
  // Anything positioned beyond the statements (for example a flag in an unfinished sentence) still appears.
  const rest = all.filter((m) => !used.has(m.i));
  if (rest.length) out.push(...rest.map((m) => m.node));
  return <>{out}</>;
}

/* ---------- reading flow: headings, paragraphs, lists and quotations the model wrote as markdown (presentation only) ---------- */

/** A single line's char range, excluding its trailing newline. */
interface RawLine { from: number; to: number; text: string }

function splitLines(text: string): RawLine[] {
  const lines: RawLine[] = [];
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length || text[i] === "\n") {
      lines.push({ from: start, to: i, text: text.slice(start, i) });
      start = i + 1;
    }
  }
  return lines;
}

/**
 * A line that is entirely `**bold**` (the model's own heading style) or a markdown ATX heading (`#`, `##`, …): its level,
 * and the char range of the label itself, with the `**`/`#` markers excluded (offsets local to `line`, not yet shifted
 * by the line's position in the full text). A statement a few words into a heading (the backend may split a sentence at
 * "1." as if it ended there) still only tags that word: the `**` markers are cut by range, never by text search, so a
 * stray `**` inside a citation or a tag's own text is never mistaken for one.
 */
function headingBounds(line: string): { level: 1 | 2; from: number; to: number } | null {
  const indent = line.length - line.trimStart().length;
  const trimmed = line.trim();
  const bold = /^\*\*(.+)\*\*$/.exec(trimmed);
  if (bold) {
    const label = bold[1].trim();
    if (!label) return null;
    // "2.1 Pre-training and Transfer" reads as a sub-heading of "2. The Transformer Architecture".
    const level = /^\d+\.\d/.test(label) ? 2 : 1;
    return { level, from: indent + 2, to: indent + trimmed.length - 2 };
  }
  const atx = /^(#{1,6})\s+(.+)$/.exec(trimmed);
  if (atx && atx[2].trim()) return { level: atx[1].length >= 3 ? 2 : 1, from: indent + atx[0].length - atx[2].length, to: indent + trimmed.length };
  return null;
}

type LineKind = "blank" | "heading" | "list-ul" | "list-ol" | "quote" | "text";
const LIST_UL_RE = /^(?:-|\*)\s+/;
const LIST_OL_RE = /^\d+\.\s+/;
const QUOTE_RE = /^>\s?/;

function classifyLine(line: string): LineKind {
  const t = line.trim();
  if (!t) return "blank";
  if (headingBounds(line)) return "heading";
  if (LIST_UL_RE.test(t)) return "list-ul";
  if (LIST_OL_RE.test(t)) return "list-ol";
  if (QUOTE_RE.test(t)) return "quote";
  return "text";
}

interface FlowBlock {
  from: number;
  to: number;
  kind: "heading" | "paragraph" | "list" | "quote";
  level?: 1 | 2;
  ordered?: boolean;
  /** The first item's own number, so a list that picks up mid-sequence (e.g. starts at "4.") numbers correctly. */
  start?: number;
  /** For a list or a quotation: each line's range with its `- `/`1. `/`> ` marker already excluded. */
  items?: { from: number; to: number }[];
}

/** Groups the answer's lines into headings, paragraphs, lists and quotations, by markdown shape alone (plan: presentation only). */
function groupBlocks(text: string): FlowBlock[] {
  const lines = splitLines(text);
  const blocks: FlowBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const kind = classifyLine(lines[i].text);
    if (kind === "blank") { i++; continue; }
    if (kind === "heading") {
      const hb = headingBounds(lines[i].text)!;
      blocks.push({ from: lines[i].from + hb.from, to: lines[i].from + hb.to, kind: "heading", level: hb.level });
      i++;
      continue;
    }
    if (kind === "list-ul" || kind === "list-ol" || kind === "quote") {
      const markerRe = kind === "quote" ? QUOTE_RE : kind === "list-ul" ? LIST_UL_RE : LIST_OL_RE;
      const firstLine = lines[i].text.trim();
      const items: { from: number; to: number }[] = [];
      while (i < lines.length && classifyLine(lines[i].text) === kind) {
        const indent = lines[i].text.length - lines[i].text.trimStart().length;
        const markerLen = markerRe.exec(lines[i].text.trim())?.[0].length ?? 0;
        items.push({ from: lines[i].from + indent + markerLen, to: lines[i].to });
        i++;
      }
      const start = kind === "list-ol" ? Number(/^\d+/.exec(firstLine)?.[0]) : undefined;
      blocks.push(
        kind === "quote"
          ? { from: items[0].from, to: items[items.length - 1].to, kind: "quote", items }
          : { from: items[0].from, to: items[items.length - 1].to, kind: "list", ordered: kind === "list-ol", start, items },
      );
      continue;
    }
    const start = i;
    while (i < lines.length && classifyLine(lines[i].text) === "text") i++;
    blocks.push({ from: lines[start].from, to: lines[i - 1].to, kind: "paragraph" });
  }
  return blocks;
}

/** Shared params for rendering one slice of an answer's text through Body or StatementBody, offsets rebased to the slice. */
interface FlowProps {
  text: string;
  statements: readonly StoredStatement[];
  citations: readonly StoredCitation[];
  flags: Flags;
  lib: ChatLibrary;
  nav: ChatNav;
  onSnapshot: (c: StoredCitation) => void;
  onCard: (c: StoredCitation, s?: StoredStatement) => void;
  base?: number;
  notes?: ReadonlyMap<number, readonly StructureNoteCode[]>;
  perMarker?: boolean;
}

/** Renders the answer's prose as headings, paragraphs, lists and quotations instead of one block of pre-wrapped text. */
function FlowBlocks({ text, statements, citations, flags, lib, nav, onSnapshot, onCard, base = 0, notes, perMarker = false }: FlowProps) {
  const blocks = groupBlocks(text);
  const renderSlice = (from: number, to: number, last: boolean, key: string) => {
    const inRange = (at: number) => at >= from && (last ? true : at < to);
    const slice = text.slice(from, to);
    const sts = statements.filter((st) => inRange(st.from)).map((st) => ({ ...st, from: st.from - from, to: st.to - from }));
    const cits = citations.filter((c) => inRange(c.at)).map((c) => ({ ...c, at: c.at - from, ...(c.from !== undefined ? { from: Math.max(0, c.from - from) } : {}) }));
    const fls = flags.filter((f) => inRange(f.at)).map((f) => ({ ...f, at: f.at - from }));
    return sts.length > 0 ? (
      <StatementBody key={key} text={slice} statements={sts} citations={cits} flags={fls} lib={lib} nav={nav} onSnapshot={onSnapshot} onCard={onCard} base={base + from} notes={notes} perMarker={perMarker} />
    ) : (
      <Body key={key} text={slice} citations={cits} flags={fls} lib={lib} nav={nav} onSnapshot={onSnapshot} />
    );
  };
  return (
    <>
      {blocks.map((b, i) => {
        const last = i === blocks.length - 1;
        if (b.kind === "heading") {
          const cls = b.level === 2 ? "mt-3 text-[12.5px] font-semibold text-fg first:mt-0" : "mt-4 text-[14px] font-semibold text-fg first:mt-0";
          return b.level === 2 ? <h5 key={i} className={cls}>{renderSlice(b.from, b.to, last, `h${i}`)}</h5> : <h4 key={i} className={cls}>{renderSlice(b.from, b.to, last, `h${i}`)}</h4>;
        }
        if (b.kind === "quote") {
          return (
            <blockquote key={i} className="my-2 space-y-1 border-l-2 border-accent-strong/60 pl-3 text-fg/90 italic">
              {b.items!.map((it, j) => <p key={j} className="leading-[1.7]">{renderSlice(it.from, it.to, last && j === b.items!.length - 1, `q${i}-${j}`)}</p>)}
            </blockquote>
          );
        }
        if (b.kind === "list") {
          const items = b.items!;
          return b.ordered ? (
            <ol key={i} start={b.start} className="my-2 list-decimal space-y-1 pl-5 text-[13px] leading-[1.7] text-fg">
              {items.map((it, j) => <li key={j}>{renderSlice(it.from, it.to, last && j === items.length - 1, `li${i}-${j}`)}</li>)}
            </ol>
          ) : (
            <ul key={i} className="my-2 list-disc space-y-1 pl-5 text-[13px] leading-[1.7] text-fg">
              {items.map((it, j) => <li key={j}>{renderSlice(it.from, it.to, last && j === items.length - 1, `li${i}-${j}`)}</li>)}
            </ul>
          );
        }
        return <p key={i} className="mt-2.5 text-[13px] leading-[1.7] text-fg first:mt-0">{renderSlice(b.from, b.to, last, `p${i}`)}</p>;
      })}
    </>
  );
}

/**
 * The text of a synthesis, split at its section headings (plan 11.4). Each section is rendered by the same Body or
 * StatementBody as a chat answer, on a slice of the text with every offset shifted, so statements, chips and checks behave
 * exactly as in chat. Marks belong to the section their offset falls in.
 */
function SectionedText({ p, onSnapshot, onCard }: { p: AnswerViewProps; onSnapshot: (c: StoredCitation) => void; onCard: (c: StoredCitation, s?: StoredStatement) => void }) {
  const sections = p.sections ?? [];
  const text = p.text;
  const msg = { statements: p.statements ? [...p.statements] : undefined, sections: [...sections], citations: [...p.citations], context: p.report ? { passages: p.report.sent.length, omitted: p.report.omitted, report: p.report } : undefined };
  const all = p.statements && p.statements.length > 0 ? structureNotes(msg) : [];
  const noteMap = new Map<number, StructureNoteCode[]>();
  for (const n of all) if (n.statement !== undefined && p.statements) noteMap.set(p.statements[n.statement].from, [...(noteMap.get(p.statements[n.statement].from) ?? []), n.code]);

  const bounds: { section?: StoredSection; index: number; from: number; to: number }[] = [];
  if (sections[0] && sections[0].at > 0) bounds.push({ index: -1, from: 0, to: sections[0].at });
  sections.forEach((s, i) => bounds.push({ section: s, index: i, from: s.at, to: sections[i + 1]?.at ?? text.length + 1 }));

  return (
    <>
      {bounds.map((b) => {
        const last = b.to > text.length;
        const inRange = (at: number) => at >= b.from && (last ? true : at < b.to);
        const raw = text.slice(b.from, Math.min(b.to, text.length));
        const slice = raw.trimEnd();
        const sts = (p.statements ?? []).filter((st) => inRange(st.from)).map((st) => ({ ...st, from: st.from - b.from, to: st.to - b.from }));
        const cits = p.citations.filter((c) => inRange(c.at)).map((c) => ({ ...c, at: c.at - b.from, ...(c.from !== undefined ? { from: Math.max(0, c.from - b.from) } : {}) }));
        const fls = (p.flags ?? []).filter((f) => inRange(f.at)).map((f) => ({ ...f, at: f.at - b.from }));
        return (
          <div key={b.index}>
            {b.section && <SectionHeader section={b.section} index={b.index} notes={all} />}
            {slice && <FlowBlocks text={slice} statements={sts} citations={cits} flags={fls} lib={p.lib} nav={p.nav} onSnapshot={onSnapshot} onCard={onCard} base={b.from} notes={noteMap} perMarker />}
          </div>
        );
      })}
    </>
  );
}

function InsertControl({ onInsert }: { onInsert: () => string }) {
  const [msg, setMsg] = useState("");
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
      <button type="button" data-insert-answer onClick={() => setMsg(onInsert())} className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-0.5 font-medium hover:border-accent/50 hover:text-fg">
        Insert into document
      </button>
      <span role="status" data-insert-status>{msg}</span>
    </div>
  );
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

        {p.text && p.sections && p.sections.length > 0 && (
          <div data-synthesis-text className="text-[13px] leading-relaxed text-fg">
            <SectionedText p={p} onSnapshot={setSnapshot} onCard={(c, s) => setCard({ c, s })} />
          </div>
        )}
        {p.text && !(p.sections && p.sections.length > 0) && (
          <FlowBlocks text={p.text} statements={p.statements ?? []} citations={p.citations} flags={p.flags ?? []} lib={p.lib} nav={p.nav} onSnapshot={setSnapshot} onCard={(c, s) => setCard({ c, s })} />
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

        {!local && !streaming && p.synthesis && p.text && (
          <SynthesisFooter message={{ text: p.text, citations: [...p.citations], statements: p.statements ? [...p.statements] : undefined, sections: p.sections ? [...p.sections] : undefined, synthesis: p.synthesis, context: p.report ? { passages: p.report.sent.length, omitted: p.report.omitted, report: p.report } : undefined }} lib={p.lib} nav={p.nav} />
        )}

        {!local && !streaming && p.text && p.onInsert && <InsertControl onInsert={p.onInsert} />}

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
