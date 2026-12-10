import { type Budget, DEFAULT_BUDGET, estimateTokens, HISTORY_SHARE, MAX_HISTORY_TURN_CHARS, MAX_HISTORY_TURNS, MAX_PASSAGES, MAX_QUESTION_CHARS } from "./budget";
import { formatPassage, RETRIEVAL_NOTE_RESERVE_CHARS, SYNTHESIS_NOTE_RESERVE_CHARS, SYNTHESIS_PROMPT_RESERVE_TOKENS, SYSTEM_PROMPT } from "./prompt";
import type { Ranked } from "./retrieval/rank";
import type { ChatRequestBody, ChatScope, ContextPassage, HistoryTurn } from "./types";

/**
 * Packs ranked passages into a request that fits the input budget (approved decision A10). Runs in the browser before
 * sending; the server checks the same budget again and never trusts this estimate alone.
 *
 * Order of priority: the question, the selection (pinned), then passages in rank order. A passage that does not fit is
 * skipped and the next, smaller one is tried. Everything left out is counted, so the answer can say what it did not see.
 */

export interface PackInput {
  question: string;
  scope: ChatScope;
  ranked: readonly Ranked<ContextPassage>[];
  history?: readonly HistoryTurn[];
  budget?: Budget;
  task?: "chat" | "synthesis";
}

export interface Packed {
  body: ChatRequestBody;
  estimatedInputTokens: number;
  included: number;
  omitted: number;
}

/** Fixed cost of the instructions and section headings. */
export const PROMPT_OVERHEAD_TOKENS = estimateTokens(SYSTEM_PROMPT) + 40;
/** Room kept for the retrieval note (plan 7.1), whatever it ends up saying. */
export const RETRIEVAL_NOTE_TOKENS = estimateTokens("x".repeat(RETRIEVAL_NOTE_RESERVE_CHARS));

/** Fixed prompt cost for a task. Chat is exactly `PROMPT_OVERHEAD_TOKENS`; synthesis budgets against its reserve (plan S-AC5). */
export const promptOverheadTokens = (task: "chat" | "synthesis" = "chat"): number => (task === "synthesis" ? SYNTHESIS_PROMPT_RESERVE_TOKENS + 40 : PROMPT_OVERHEAD_TOKENS);
/** Room kept for the retrieval note, per task. Chat is exactly `RETRIEVAL_NOTE_TOKENS`. */
export const retrievalNoteTokens = (task: "chat" | "synthesis" = "chat"): number => (task === "synthesis" ? estimateTokens("x".repeat(SYNTHESIS_NOTE_RESERVE_CHARS)) : RETRIEVAL_NOTE_TOKENS);

/** Keeps the newest turns that fit within a share of the budget; long turns are shortened. */
export function trimHistory(history: readonly HistoryTurn[], maxTokens: number): HistoryTurn[] {
  const out: HistoryTurn[] = [];
  let used = 0;
  for (let i = history.length - 1; i >= 0 && out.length < MAX_HISTORY_TURNS; i--) {
    const h = history[i];
    const text = h.text.length > MAX_HISTORY_TURN_CHARS ? `${h.text.slice(0, MAX_HISTORY_TURN_CHARS)}…` : h.text;
    const cost = estimateTokens(text) + 4;
    if (used + cost > maxTokens) break;
    out.unshift({ role: h.role, text });
    used += cost;
  }
  return out;
}

export function packContext(input: PackInput): Packed {
  const budget = input.budget ?? DEFAULT_BUDGET;
  const question = input.question.trim().slice(0, MAX_QUESTION_CHARS);
  const task = input.task ?? "chat";
  let used = promptOverheadTokens(task) + retrievalNoteTokens(task) + estimateTokens(question);
  const history = trimHistory(input.history ?? [], Math.floor(budget.maxInputTokens * HISTORY_SHARE));
  for (const h of history) used += estimateTokens(h.text) + 4;

  const passages: ContextPassage[] = [];
  for (const { item } of input.ranked) {
    if (passages.length >= MAX_PASSAGES) break;
    // Estimate with a placeholder marker as long as the real one will be.
    const cost = estimateTokens(formatPassage({ marker: `P${passages.length + 1}`, kind: item.kind, cls: item.cls, label: item.label, text: item.text })) + 2;
    if (used + cost > budget.maxInputTokens) continue;
    passages.push({ kind: item.kind, ...(item.cls ? { cls: item.cls } : {}), label: item.label, text: item.text, ref: { ...item.ref } });
    used += cost;
  }
  const omitted = input.ranked.length - passages.length;
  return {
    body: { question, scope: input.scope, history, passages, omitted, task },
    estimatedInputTokens: used,
    included: passages.length,
    omitted,
  };
}
