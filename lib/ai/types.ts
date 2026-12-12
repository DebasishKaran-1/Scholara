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

/**
 * What a passage IS (M4-C, plan 5.3). Refines `kind`; derived by the browser from Scholara's own records and coherence-checked by
 * the server (a class can only downgrade, never upgrade). User-authored classes are never "what the source says".
 */
export type PassageClass =
  | "source_quotation"
  | "captured_finding"
  | "captured_statistic"
  | "user_paraphrase"
  | "user_note"
  | "pdf_text"
  | "source_details"
  | "user_draft"
  | "user_selection"
  | "evidence_unclassified";

/** One unit of context, as the browser sends it. The server numbers them [P1], [P2], ... in this order. */
export interface ContextPassage {
  kind: PassageKind;
  /** Advisory: the server accepts it only when coherent with `kind`; the browser re-derives it from the live record for display. */
  cls?: PassageClass;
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
  /** Counts only (never research content): lets the model say what the sent passages do not cover (plan 7.1). */
  retrieval?: RetrievalNote;
  task?: "chat" | "synthesis";
}

/** What the retrieval could not offer. Counts and one flag only; rendered to fixed sentences by `retrievalNoteText`. */
export interface RetrievalNote {
  /** No source, evidence or PDF passage matched (only the user's own writing, or nothing). */
  noResearchMatched?: boolean;
  /** Matching passages left out for budget. */
  omitted?: number;
  /** Project PDFs without extractable text. */
  pdfsWithoutText?: number;
  /** Synthesis only (M4-D): how many sources the user selected. Used as the denominator of the sentences below. */
  sourcesSelected?: number;
  /** Synthesis only: selected sources with no usable passage (no text, or only the user's own words). */
  sourcesWithoutText?: number;
  /** Synthesis only: selected sources that had usable passages, none of which fit the input budget. */
  sourcesOmittedForBudget?: number;
}

/** A passage as numbered by the server for one request. */
export interface ManifestEntry {
  /** "P1", "P2", ... unique within one request only. */
  marker: string;
  kind: PassageKind;
  /** Always set on the server: the coherent class for `kind` (defaulted to the weakest). */
  cls?: PassageClass;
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
  | "incomplete"
  /** POST /api/ai/transcribe only: the audio was well-formed but Whisper heard no speech in it. */
  | "empty_audio";

export type LimitCounter = "requests_per_minute" | "requests_per_day" | "tokens_per_minute" | "tokens_per_day";

export type FlagReason = "unknown_marker" | "malformed_marker" | "free_text_reference" | "free_text_page";

/**
 * Statement classes (M4-C, plan 5.2): exactly one per statement. The "may state a fact" heuristic is an independent flag
 * (`mayStateFact`), never a class. An uncited statement is NOT classed as interpretation.
 */
export type StatementClass = "cited" | "cited_group" | "interpretation" | "uncited";

/** The complete set of check results (plan 6.4). Neutral facts about the SENT text; none says a claim is correct. */
export type CheckCode = "quote_in_cited" | "quote_in_other" | "quote_not_found" | "figure_in_cited" | "figure_not_found";

export interface ClaimCheck {
  code: CheckCode;
  /** The quoted words or the number, as written in the answer. */
  text: string;
  /** For quotations found in a sent passage: its marker. */
  marker?: string;
}

/**
 * Synthesis sections (M4-D plan 6.3, decision D4): five fixed sections plus a visibly distinct `other` fallback for any
 * heading the model invents. There is no theme id and no level (theme labels are not part of the first release).
 */
export type SectionId = "common" | "differences" | "single" | "gaps" | "interpretation" | "other";

/** Events streamed by /api/ai/chat as newline-delimited JSON. */
export type AiEvent =
  /** `task` is present for synthesis only; `promptVersion` is the version of that task's prompt (D14). */
  | { type: "start"; requestId: string; model: string; passages: number; omitted: number; promptVersion?: number; task?: "synthesis"; pad?: string }
  | { type: "text"; text: string }
  /** `at` is the character offset in the answer text (markers removed) just after the cited claim. */
  | { type: "citation"; seq?: number; marker: string; /** start of the statement this citation belongs to (M4-C) */ from?: number; at: number; kind: PassageKind; ref: PassageRef; label: string }
  /** M4-C: a statement is final. `from`/`to` are offsets in the answer text (markers removed). */
  | { type: "statement"; seq?: number; from: number; to: number; cls: StatementClass; markers: string[]; sentences: number; mayStateFact?: boolean; checks?: ClaimCheck[] }
  /** M4-D: a section heading was recognised on a complete line. `at` is the marker-free text offset where the section starts. Synthesis only. */
  | { type: "section"; seq?: number; id: SectionId; title: string; at: number }
  | { type: "flag"; seq?: number; reason: FlagReason; raw: string; at: number }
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
