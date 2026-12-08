import "server-only";
import type { ReasoningEffort } from "./config";

/**
 * Scholara's own provider interface (approved decision A1). The route talks only to this; GroqProvider and MockProvider
 * implement it. `open` resolves once the provider has accepted the request (so a rate-limit refusal can still be
 * returned as HTTP 429 before anything is streamed), then `events` yields the answer.
 */

export interface ProviderRequest {
  model: string;
  system: string;
  user: string;
  maxCompletionTokens: number;
  reasoningEffort: ReasoningEffort;
}

export type ProviderEvent =
  | { type: "text"; text: string }
  | { type: "usage"; inputTokens: number; outputTokens: number }
  | { type: "finish"; reason: "stop" | "length" };

export interface ProviderStream {
  /** Response headers (for x-ratelimit-*), when the provider has them. */
  headers: Headers | null;
  events: AsyncIterable<ProviderEvent>;
}

export type ProviderErrorKind = "rate_limited" | "capacity" | "server" | "auth" | "model_unavailable" | "bad_request" | "network" | "aborted";

export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
    readonly opts: { status?: number; retryAfter?: number; headers?: Headers | null } = {},
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export interface AiProvider {
  readonly name: "groq" | "mock" | "off";
  open(req: ProviderRequest, signal: AbortSignal): Promise<ProviderStream>;
}
