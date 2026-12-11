import { DEFAULT_LIMITS, type ContextReport, MAX_SECTION_TITLE_STORED, MAX_SECTIONS_STORED, type MessageStatus, type StoredCitation, type StoredMessage, type StoredPassage, type StoredSection, type StoredStatement, type StoredSynthesis } from "../conversation";
import type { AiErrorCode, AiEvent, FinishReason, FlagReason, LimitCounter, UsageReport } from "../types";

/**
 * The state of one answer while it streams, as a pure reducer (M4-B). No React, so it is unit-tested directly.
 *
 * Citations: the server numbers passages in the order sent, so [P n] is `sent[n-1]`. The quote shown for a citation
 * is Scholara's own snapshot of the passage that was sent (A8), never model text. As a guard against any numbering
 * drift, a citation takes the snapshot only when the server reports the same passage count and the citation's ids and
 * label match the sent passage; otherwise it keeps the server's ids and label and shows no snapshot.
 */

export type AnswerPhase = "gathering" | "waiting" | "streaming" | "finished";

export interface AnswerError {
  code: AiErrorCode;
  message: string;
  retryAfter?: number;
  counter?: LimitCounter;
}

export interface AnswerState {
  phase: AnswerPhase;
  text: string;
  citations: StoredCitation[];
  flags: { reason: FlagReason; raw: string; at: number }[];
  /** M4-C: statements in stream order. */
  statements: StoredStatement[];
  /** M4-D: section headings of a synthesis, in stream order. */
  sections: StoredSection[];
  /** Highest event `seq` applied: a replayed or duplicated event is ignored (idempotent reducer). */
  lastSeq: number;
  status?: MessageStatus;
  finish?: FinishReason;
  error?: AnswerError;
  warnings: { counter: LimitCounter; used: number; limit: number }[];
  usage?: UsageReport;
  model?: string;
  /** True once the server's passage count was seen to differ from what was sent. */
  mismatch: boolean;
  serverPassages?: number;
}

export const initialAnswer = (): AnswerState => ({ phase: "gathering", text: "", citations: [], flags: [], statements: [], sections: [], lastSeq: 0, warnings: [], mismatch: false });

/** Context is built and the request is on its way. */
export const sending = (s: AnswerState): AnswerState => ({ ...s, phase: "waiting" });

const sameRef = (a: object, b: object) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

export function reduceAnswer(s: AnswerState, e: AiEvent, sent: readonly StoredPassage[]): AnswerState {
  if (s.phase === "finished") return s;
  if ((e.type === "citation" || e.type === "flag" || e.type === "statement" || e.type === "section") && e.seq !== undefined) {
    if (e.seq <= s.lastSeq) return s;
    s = { ...s, lastSeq: e.seq };
  }
  switch (e.type) {
    case "start":
      return { ...s, phase: "streaming", model: e.model, serverPassages: e.passages, mismatch: e.passages !== sent.length };
    case "text":
      return { ...s, phase: "streaming", text: s.text + e.text };
    case "citation": {
      const p = sent[Number(e.marker.slice(1)) - 1];
      const trusted = !s.mismatch && !!p && p.marker === e.marker && sameRef(p.ref, e.ref) && p.label === e.label;
      // Class, fingerprints and the longer passage come from what the BROWSER sent, never from the server's event.
      const first = !s.citations.some((c) => c.marker === e.marker);
      const extra = trusted
        ? { ...(p.cls ? { cls: p.cls } : {}), ...(first && p.passage ? { passage: p.passage } : {}), ...(p.fp ? { fp: p.fp } : {}), ...(p.fieldFp ? { fieldFp: p.fieldFp } : {}), ...(p.sourceTitle ? { sourceTitle: p.sourceTitle } : {}), ...(p.fileHash ? { fileHash: p.fileHash } : {}) }
        : {};
      return { ...s, mismatch: s.mismatch || !trusted, citations: [...s.citations, { marker: e.marker, kind: e.kind, ref: { ...e.ref }, label: e.label, at: e.at, quote: trusted ? p.quote : "", ...(e.from !== undefined ? { from: e.from } : {}), ...extra }] };
    }
    case "section": {
      // The title and offset are kept as the server sent them, clamped. Offsets inside the text received so far only.
      if (s.sections.length >= MAX_SECTIONS_STORED) return s;
      const at = Math.min(Math.max(0, Math.floor(e.at)), s.text.length);
      const prev = s.sections.at(-1);
      return { ...s, sections: [...s.sections, { id: e.id, title: e.title.slice(0, MAX_SECTION_TITLE_STORED), at: prev ? Math.max(prev.at, at) : at }] };
    }
    case "flag":
      return { ...s, flags: [...s.flags, { reason: e.reason, raw: e.raw, at: e.at }] };
    case "warning":
      return { ...s, warnings: [...s.warnings.filter((w) => w.counter !== e.counter), { counter: e.counter, used: e.used, limit: e.limit }] };
    case "error":
      return { ...s, error: { code: e.code, message: e.message, ...(e.retryAfter !== undefined ? { retryAfter: e.retryAfter } : {}), ...(e.counter ? { counter: e.counter } : {}) } };
    case "statement":
      // The citation's `from` was a provisional offset computed on partial text; the statement's is final.
      const cites = s.citations.map((c) => (e.markers.includes(c.marker) && c.at >= e.from && c.at <= e.to ? { ...c, from: e.from } : c));
      return { ...s, citations: cites, statements: [...s.statements, { from: e.from, to: e.to, cls: e.cls, markers: [...e.markers], sentences: e.sentences, ...(e.mayStateFact ? { mayStateFact: true } : {}), ...(e.checks?.length ? { checks: e.checks.map((c) => ({ ...c })) } : {}) }] };
    case "done": {
      const status: MessageStatus = e.finish === "stop" ? "complete" : e.finish === "aborted" ? "stopped" : s.text ? "incomplete" : "error";
      return { ...s, phase: "finished", finish: e.finish, usage: e.usage, status };
    }
  }
}

/** The stream is over (or was stopped) without a `done` event. */
export function endAnswer(s: AnswerState, stopped: boolean): AnswerState {
  if (s.phase === "finished") return s;
  const status: MessageStatus = stopped ? "stopped" : s.error ? (s.text ? "incomplete" : "error") : s.text ? "incomplete" : "error";
  return { ...s, phase: "finished", status, finish: stopped ? "aborted" : "error" };
}

export interface MessageMeta {
  /** M4-D: what a synthesis was asked for (ids only); stored on the answer. */
  synthesis?: StoredSynthesis;
  id: string;
  createdAt: number;
  report: ContextReport;
}

function buildMessage(s: AnswerState, meta: MessageMeta): StoredMessage {
  return {
    id: meta.id,
    role: "assistant",
    origin: "ai",
    text: s.text,
    citations: s.citations,
    ...(s.flags.length ? { flags: s.flags } : {}),
    ...(s.statements.length ? { statements: s.statements } : {}),
    ...(s.sections.length ? { sections: s.sections } : {}),
    ...(meta.synthesis ? { synthesis: { ...meta.synthesis, sourceIds: [...meta.synthesis.sourceIds] } } : {}),
    status: s.status ?? "error",
    scope: meta.report.scope,
    // The longer per-passage snapshot lives on citations only (first citation of each marker), to stay within the message size cap.
    context: { passages: meta.report.sent.length, omitted: meta.report.omitted, report: { ...meta.report, sent: meta.report.sent.map((p) => without(p, "passage")) } },
    ...(s.usage ? { usage: s.usage } : {}),
    ...(s.model ? { model: s.model } : {}),
    createdAt: meta.createdAt,
  };
}

const without = <T extends object, K extends keyof T>(o: T, ...keys: K[]): Omit<T, K> => {
  const c = { ...o };
  for (const k of keys) delete c[k];
  return c;
};

const bytes = (m: StoredMessage) => new TextEncoder().encode(JSON.stringify(m)).length;

/**
 * The stored message, shrunk to fit the per-message cap WITHOUT losing what the check results need (plan 6.2). Steps, in
 * order, each only if still too large: drop the longer passage snapshots (the 500-character quote stays), then keep at most
 * 4 checks per statement, then drop the per-citation copies of details that `context.report.sent` already holds. Citations, statements and classes are never dropped.
 */
export function toStoredMessage(s: AnswerState, meta: MessageMeta): StoredMessage {
  const m = buildMessage(s, meta);
  const cap = DEFAULT_LIMITS.maxMessageBytes;
  if (bytes(m) <= cap) return m;
  for (let keep = 8; keep >= 0 && bytes(m) > cap; keep -= 8) {
    let seen = 0;
    m.citations = m.citations.map((c) => {
      if (!c.passage) return c;
      if (seen++ < keep) return c;
      return without(c, "passage");
    });
  }
  for (const max of [4, 2, 1]) {
    if (bytes(m) <= cap || !m.statements) break;
    m.statements = m.statements.map((st) => (st.checks && st.checks.length > max ? { ...st, checks: st.checks.slice(0, max) } : st));
  }
  // Last resort: the report's sent list already holds the same details per marker, so drop the per-citation copies.
  if (bytes(m) > cap) m.citations = m.citations.map((c) => without(c, "sourceTitle", "fieldFp", "fileHash"));
  return m;
}
