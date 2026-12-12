import "server-only";
import { type Budget, DEFAULT_BUDGET } from "../budget";

/**
 * Server configuration for the AI route, read from environment variables (approved decisions A3, A9, A10; Revision 3).
 *
 * - AI is off unless GROQ_API_KEY is set on the server (A3). The key is only ever read here, in a server-only module,
 *   and is never sent to the browser or written to a log.
 * - AI_PROVIDER=mock runs the deterministic MockProvider instead (development and automated tests; no network, no key).
 * - The rate limits below are the ceiling. Limits Groq reports in its response headers can tighten them, never raise
 *   them (A9). The defaults are Groq's published table for openai/gpt-oss-120b; against Groq with the free-plan guard
 *   on, higher configured values are clamped to it.
 * - No other provider can be configured. There is no paid fallback.
 */

export type ProviderMode = "groq" | "mock" | "off";
export type ReasoningEffort = "low" | "medium" | "high";

export interface RateLimits {
  requestsPerMinute: number;
  requestsPerDay: number;
  tokensPerMinute: number;
  tokensPerDay: number;
}

export interface FreePlanGuard {
  enabled: boolean;
  /** If Groq reports a per-minute token limit above this, the organisation looks like a paid plan: AI requests stop. */
  maxTokensPerMinute: number;
  /** Same, for the per-day request limit. */
  maxRequestsPerDay: number;
}

export interface TranscribeLimits {
  requestsPerMinute: number;
  requestsPerDay: number;
  audioSecondsPerHour: number;
  audioSecondsPerDay: number;
}

export interface AiServerConfig {
  mode: ProviderMode;
  /** Present only when mode is "groq". Never log or return this. */
  apiKey?: string;
  chatModel: string;
  synthesisModel: string;
  reasoningEffort: ReasoningEffort;
  budget: Budget;
  limits: RateLimits;
  guard: FreePlanGuard;
  /** Optional local defence-in-depth token (not authentication). */
  accessToken?: string;
  /** Extra origins allowed besides the server's own (rarely needed). */
  allowedOrigins: string[];
  maxBodyBytes: number;
  /** Groq 429s with a retry-after up to this many seconds are retried once, before streaming starts. */
  maxAutoRetrySeconds: number;
  /** Voice-to-text (POST /api/ai/transcribe). Same GROQ_API_KEY and on/off mode as chat; its own model and limits. */
  transcribeModel: string;
  transcribeLimits: TranscribeLimits;
  /** Groq's free-tier upload cap (25 MB). A request above this is rejected before the body is read in full. */
  maxAudioBytes: number;
  /** Scholara's own recording-length cap, well under Groq's limits; enforced mainly by the browser auto-stopping. */
  maxAudioDurationSeconds: number;
}

export const DEFAULT_MODEL = "openai/gpt-oss-120b";
export const PUBLISHED_FREE_LIMITS: RateLimits = { requestsPerMinute: 30, requestsPerDay: 1000, tokensPerMinute: 8000, tokensPerDay: 200000 };
export const MAX_BODY_BYTES = 4 * 1024 * 1024;

export const DEFAULT_TRANSCRIBE_MODEL = "whisper-large-v3-turbo";
/** Groq's published free-tier table for whisper-large-v3-turbo: 20 RPM, 2K RPD, 7.2K audio-seconds/hour, 28.8K/day. */
export const PUBLISHED_FREE_TRANSCRIBE_LIMITS: TranscribeLimits = { requestsPerMinute: 20, requestsPerDay: 2000, audioSecondsPerHour: 7200, audioSecondsPerDay: 28800 };
/** Groq's free-tier max upload size for one transcription request. */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
export const DEFAULT_MAX_AUDIO_DURATION_SECONDS = 120;

type Env = Readonly<Record<string, string | undefined>>;

const int = (env: Env, name: string, fallback: number, min = 1): number => {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min ? n : fallback;
};

const str = (env: Env, name: string): string | undefined => env[name]?.trim() || undefined;

export function readConfig(env: Env = process.env): AiServerConfig {
  const apiKey = str(env, "GROQ_API_KEY");
  const mode: ProviderMode = env.AI_PROVIDER?.trim() === "mock" ? "mock" : apiKey ? "groq" : "off";
  const effort = env.AI_REASONING_EFFORT?.trim();
  const guardEnabled = env.AI_ALLOW_NON_FREE_PLAN?.trim() !== "1";
  // AI_LIMIT_* may always lower the starting limits. Raising them above the published free tier is a QA-only
  // override: it takes effect only with the mock provider (AI_PROVIDER=mock), or when the operator has turned the
  // free-plan guard off. Against Groq with the guard on, higher values are clamped to the free-tier figures.
  const allowRaise = mode === "mock" || !guardEnabled;
  const limit = (name: string, free: number) => {
    const v = int(env, name, free);
    return allowRaise ? v : Math.min(v, free);
  };
  const limits: RateLimits = {
    requestsPerMinute: limit("AI_LIMIT_RPM", PUBLISHED_FREE_LIMITS.requestsPerMinute),
    requestsPerDay: limit("AI_LIMIT_RPD", PUBLISHED_FREE_LIMITS.requestsPerDay),
    tokensPerMinute: limit("AI_LIMIT_TPM", PUBLISHED_FREE_LIMITS.tokensPerMinute),
    tokensPerDay: limit("AI_LIMIT_TPD", PUBLISHED_FREE_LIMITS.tokensPerDay),
  };
  return {
    mode,
    ...(mode === "groq" ? { apiKey } : {}),
    chatModel: str(env, "AI_CHAT_MODEL") ?? DEFAULT_MODEL,
    synthesisModel: str(env, "AI_SYNTHESIS_MODEL") ?? str(env, "AI_CHAT_MODEL") ?? DEFAULT_MODEL,
    reasoningEffort: effort === "medium" || effort === "high" ? effort : "low",
    budget: {
      maxInputTokens: int(env, "AI_MAX_INPUT_TOKENS", DEFAULT_BUDGET.maxInputTokens, 500),
      maxCompletionTokens: int(env, "AI_MAX_COMPLETION_TOKENS", DEFAULT_BUDGET.maxCompletionTokens, 64),
    },
    limits,
    guard: {
      enabled: guardEnabled,
      maxTokensPerMinute: int(env, "AI_FREE_PLAN_MAX_TPM", PUBLISHED_FREE_LIMITS.tokensPerMinute),
      maxRequestsPerDay: int(env, "AI_FREE_PLAN_MAX_RPD", PUBLISHED_FREE_LIMITS.requestsPerDay),
    },
    ...(str(env, "SCHOLARA_AI_TOKEN") ? { accessToken: str(env, "SCHOLARA_AI_TOKEN") } : {}),
    allowedOrigins: (env.AI_ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    maxBodyBytes: MAX_BODY_BYTES,
    maxAutoRetrySeconds: 10,
    transcribeModel: str(env, "AI_TRANSCRIBE_MODEL") ?? DEFAULT_TRANSCRIBE_MODEL,
    transcribeLimits: {
      requestsPerMinute: limit("AI_TRANSCRIBE_LIMIT_RPM", PUBLISHED_FREE_TRANSCRIBE_LIMITS.requestsPerMinute),
      requestsPerDay: limit("AI_TRANSCRIBE_LIMIT_RPD", PUBLISHED_FREE_TRANSCRIBE_LIMITS.requestsPerDay),
      audioSecondsPerHour: limit("AI_TRANSCRIBE_LIMIT_ASH", PUBLISHED_FREE_TRANSCRIBE_LIMITS.audioSecondsPerHour),
      audioSecondsPerDay: limit("AI_TRANSCRIBE_LIMIT_ASD", PUBLISHED_FREE_TRANSCRIBE_LIMITS.audioSecondsPerDay),
    },
    maxAudioBytes: MAX_AUDIO_BYTES,
    maxAudioDurationSeconds: int(env, "AI_TRANSCRIBE_MAX_SECONDS", DEFAULT_MAX_AUDIO_DURATION_SECONDS, 5),
  };
}
