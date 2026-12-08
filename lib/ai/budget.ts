/**
 * Token budgets and estimation (approved decision A10, Revision 3).
 *
 * Groq documents no token-counting endpoint, so tokens are estimated from characters, deliberately on the high side:
 * 3.5 characters per token plus a 15% margin. The provider's reported usage always replaces the estimate afterwards.
 * Budgets are configurable upper bounds, not targets: context is only packed up to what the question needs.
 */

export const CHARS_PER_TOKEN = 3.5;
export const ESTIMATE_MARGIN = 0.15;

export const estimateTokens = (text: string): number => (text ? Math.ceil((text.length / CHARS_PER_TOKEN) * (1 + ESTIMATE_MARGIN)) : 0);

export interface Budget {
  /** Upper bound on the estimated input: instructions, passages, history and question. */
  maxInputTokens: number;
  /** Upper bound on generated tokens (max_completion_tokens). */
  maxCompletionTokens: number;
}

/** Defaults derived from the published free-tier limit of 8,000 tokens per minute (A10). Configurable on the server. */
export const DEFAULT_BUDGET: Budget = { maxInputTokens: 5000, maxCompletionTokens: 1500 };

export const MAX_QUESTION_CHARS = 4000;
/** History is a small share of the input: earlier turns are context, not the main material. */
export const HISTORY_SHARE = 0.2;
export const MAX_HISTORY_TURNS = 4;
export const MAX_HISTORY_TURN_CHARS = 1200;
export const MAX_PASSAGES = 40;
/** Hard character cap on the assembled prompt, independent of the estimate (A10). */
export const maxPromptChars = (b: Budget): number => Math.ceil(b.maxInputTokens * CHARS_PER_TOKEN * 1.25);
