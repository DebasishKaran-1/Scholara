import type { EvidenceId, PdfId, SourceId } from "../types";

/**
 * Shared types for the AI research assistant (M4). Provider-neutral: nothing here mentions Groq.
 * Used by the browser (context building, stream reading, citation checks) and the server (route, providers).
 */

/** What a piece of context is. Only "pdf", "evidence" and "source" are evidence; "draft", "note" and "selection" are the user's own words. */
export type PassageKind = "pdf" | "evidence" | "source" | "draft" | "note" | "selection";

export const EVIDENCE_KINDS: ReadonlySet<PassageKind> = new Set(["pdf", "evidence", "source"]);
export const isEvidenceKind = (k: PassageKind): boolean => EVIDENCE_KINDS.has(k);

/** Where a passage came from in Scholara. Every id is a stable, never-reused Scholara id. */
export interface PassageRef {
  sourceId?: SourceId;
  evidenceId?: EvidenceId;
  fileId?: PdfId;
  /** 1-based page in the PDF file (as PdfRef.page). */
  page?: number;
  documentId?: string;
}

/** One unit of context, as the browser sends it. The server numbers them [P1], [P2], ... in this order. */
export interface ContextPassage {
  kind: PassageKind;
  /** Short label shown to the model, e.g. "Vaswani et al. (2017), PDF page 4". Never cited. */
  label: string;
  text: string;
  ref: PassageRef;
}

export type ChatScope = "document" | "selection" | "project";

export interface HistoryTurn {
  role: "user" | "assistant";
  /** Plain text. Earlier answers have their citations written out as labels, never as markers. */
  text: string;
}

/** The body of POST /api/ai/chat. */
export interface ChatRequestBody {
  question: string;
  scope: ChatScope;
  history: HistoryTurn[];
  passages: ContextPassage[];
  /** Items the browser left out to stay within budget. Reported back unchanged. */
  omitted?: number;
  task?: "chat" | "synthesis";
}

/** A passage as numbered by the server for one request. */
export interface ManifestEntry {
  /** "P1", "P2", ... unique within one request only. */
  marker: string;
  kind: PassageKind;
  label: string;
  text: string;
  ref: PassageRef;
}

export type Manifest = ReadonlyMap<string, ManifestEntry>;

export type FinishReason = "stop" | "length" | "aborted" | "error";

export interface UsageReport {
  inputTokens: number;
  outputTokens: number;
  /** True when the provider did not report usage and the reservation was counted instead. */
  estimated: boolean;
}

export type AiErrorCode =
  | "not_configured"
  | "forbidden"
  | "bad_request"
  | "too_large"
  | "busy"
  | "local_limit"
  | "rate_limited"
  | "capacity"
  | "non_free_plan"
  | "auth"
  | "model_unavailable"
  | "server"
  | "network"
  | "incomplete";

export type LimitCounter = "requests_per_minute" | "requests_per_day" | "tokens_per_minute" | "tokens_per_day";

export type FlagReason = "unknown_marker" | "malformed_marker" | "free_text_reference" | "free_text_page";

/** Events streamed by /api/ai/chat as newline-delimited JSON. */
export type AiEvent =
  | { type: "start"; requestId: string; model: string; passages: number; omitted: number; pad?: string }
  | { type: "text"; text: string }
  /** `at` is the character offset in the answer text (markers removed) just after the cited claim. */
  | { type: "citation"; marker: string; at: number; kind: PassageKind; ref: PassageRef; label: string }
  | { type: "flag"; reason: FlagReason; raw: string; at: number }
  | { type: "warning"; code: "near_limit"; counter: LimitCounter; used: number; limit: number }
  | { type: "done"; finish: FinishReason; usage: UsageReport }
  | { type: "error"; code: AiErrorCode; message: string; retryAfter?: number; counter?: LimitCounter };

/** GET /api/ai/status (M4-B, B-D4). An allow-list of non-secret fields only. */
export interface AiStatus {
  available: boolean;
  provider: "groq" | "mock" | null;
  model: string | null;
  /** The server's input budget, so the browser packs to the same limit. */
  maxInputTokens: number;
}

/** JSON body of a non-streamed error response (4xx/5xx before streaming starts). */
export interface AiErrorBody {
  error: { code: AiErrorCode; message: string; retryAfter?: number; counter?: LimitCounter };
}
