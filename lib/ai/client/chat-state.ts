import type { ContextReport, MessageStatus, StoredCitation, StoredMessage, StoredPassage } from "../conversation";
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

export const initialAnswer = (): AnswerState => ({ phase: "gathering", text: "", citations: [], flags: [], warnings: [], mismatch: false });

/** Context is built and the request is on its way. */
export const sending = (s: AnswerState): AnswerState => ({ ...s, phase: "waiting" });

const sameRef = (a: object, b: object) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

export function reduceAnswer(s: AnswerState, e: AiEvent, sent: readonly StoredPassage[]): AnswerState {
  if (s.phase === "finished") return s;
  switch (e.type) {
    case "start":
      return { ...s, phase: "streaming", model: e.model, serverPassages: e.passages, mismatch: e.passages !== sent.length };
    case "text":
      return { ...s, phase: "streaming", text: s.text + e.text };
    case "citation": {
      const p = sent[Number(e.marker.slice(1)) - 1];
      const trusted = !s.mismatch && !!p && p.marker === e.marker && sameRef(p.ref, e.ref) && p.label === e.label;
      return { ...s, mismatch: s.mismatch || !trusted, citations: [...s.citations, { marker: e.marker, kind: e.kind, ref: { ...e.ref }, label: e.label, at: e.at, quote: trusted ? p.quote : "" }] };
    }
    case "flag":
      return { ...s, flags: [...s.flags, { reason: e.reason, raw: e.raw, at: e.at }] };
    case "warning":
      return { ...s, warnings: [...s.warnings.filter((w) => w.counter !== e.counter), { counter: e.counter, used: e.used, limit: e.limit }] };
    case "error":
      return { ...s, error: { code: e.code, message: e.message, ...(e.retryAfter !== undefined ? { retryAfter: e.retryAfter } : {}), ...(e.counter ? { counter: e.counter } : {}) } };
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
  id: string;
  createdAt: number;
  report: ContextReport;
}

export function toStoredMessage(s: AnswerState, meta: MessageMeta): StoredMessage {
  return {
    id: meta.id,
    role: "assistant",
    origin: "ai",
    text: s.text,
    citations: s.citations,
    ...(s.flags.length ? { flags: s.flags } : {}),
    status: s.status ?? "error",
    scope: meta.report.scope,
    context: { passages: meta.report.sent.length, omitted: meta.report.omitted, report: meta.report },
    ...(s.usage ? { usage: s.usage } : {}),
    ...(s.model ? { model: s.model } : {}),
    createdAt: meta.createdAt,
  };
}
