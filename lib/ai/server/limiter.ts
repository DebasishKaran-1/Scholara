import "server-only";
import type { LimitCounter } from "../types";
import type { FreePlanGuard, RateLimits } from "./config";

/**
 * Free-tier limiter (approved decision A9, Revision 3, header-based limits).
 *
 * Groq's limits are the real ceiling; it enforces them with HTTP 429. This limiter exists to avoid hitting that 429 and
 * to give clear messages. It is NOT a hard spending or usage limit: its counters live in memory, reset when the server
 * restarts, and are separate for each server instance. Groq's limits also apply to the whole Groq organisation, so other
 * keys or apps of the same organisation use the same allowance.
 *
 * - The configured limits are the ceiling. Limits and remaining allowances Groq reports in its x-ratelimit-* response
 *   headers can only tighten them, never raise them. Only provider responses are read here, never client headers.
 * - Before a call, the estimated input plus max_completion_tokens is reserved; afterwards the reservation is settled to
 *   the usage Groq reports, or kept in full when no usage was reported (a stopped or failed stream).
 * - The daily window is a calendar day in UTC.
 * - One request at a time (A10): a second request would exceed the per-minute token allowance.
 * - Free-plan guard: if Groq reports limits above the configured free-plan values, the organisation appears to be on a
 *   paid plan where usage could be billed, and AI requests stop until the user decides otherwise.
 */

export interface Reservation {
  readonly id: number;
  tokens: number;
  readonly at: number;
}

export type Admission =
  | { ok: true; reservation: Reservation }
  | { ok: false; code: "busy" | "local_limit" | "non_free_plan"; message: string; retryAfter?: number; counter?: LimitCounter };

export interface LimitWarning {
  counter: LimitCounter;
  used: number;
  limit: number;
}

export interface LimiterSnapshot {
  limits: RateLimits;
  usedToday: { requests: number; tokens: number };
  usedLastMinute: { requests: number; tokens: number };
  headerRemaining: { requests?: number; tokens?: number };
  nonFreePlan: boolean;
  active: number;
}

export interface Limiter {
  admit(estimatedTokens: number): Admission;
  /** Replace the reservation with what Groq reported; null keeps the full reservation (usage unknown). */
  settle(r: Reservation, actualTokens: number | null): void;
  /** The request failed before anything was generated: it still counts as a request, but uses no tokens. */
  release(r: Reservation): void;
  observeHeaders(headers: Headers | null | undefined): void;
  /** Groq answered 429: wait at least this long. */
  blockFor(seconds: number, scope: "minute" | "day"): void;
  /** Daily counters at or above `warnAt` of their limit. */
  warnings(warnAt?: number): LimitWarning[];
  snapshot(): LimiterSnapshot;
}

/** Parses Groq reset durations such as "2m59.56s", "7.66s", "1h2m3s" or "120ms" into seconds. */
export function parseDuration(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const t = raw.trim();
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  let total = 0;
  let matched = false;
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) {
    matched = true;
    const v = Number(m[1]);
    total += m[2] === "h" ? v * 3600 : m[2] === "m" ? v * 60 : m[2] === "s" ? v : v / 1000;
  }
  return matched ? total : undefined;
}

const num = (h: Headers, name: string): number | undefined => {
  const v = h.get(name);
  if (v === null || v.trim() === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};

export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const secondsToUtcMidnight = (ms: number): number => Math.ceil((Date.UTC(new Date(ms).getUTCFullYear(), new Date(ms).getUTCMonth(), new Date(ms).getUTCDate() + 1) - ms) / 1000);

export function createLimiter(initial: RateLimits, guard: FreePlanGuard, now: () => number = Date.now): Limiter {
  /** The configured limits are the ceiling: provider-reported limits may tighten them, never raise them. */
  const ceiling: Readonly<RateLimits> = { ...initial };
  const limits: RateLimits = { ...initial };
  let day = utcDay(now());
  let dayRequests = 0;
  let dayTokens = 0;
  /** Per-request entries in the last minute (token amounts are updated on settle). */
  let minute: Reservation[] = [];
  const active = new Set<number>();
  let nextId = 1;
  let nonFreePlan = false;
  /** Allowance reported by Groq, valid until the reported reset time (ms). */
  let hdrTokens: { remaining: number; until: number } | undefined;
  let hdrRequests: { remaining: number; until: number } | undefined;
  let blockedUntil = 0;
  let blockedScope: "minute" | "day" = "minute";

  const roll = (t: number) => {
    const d = utcDay(t);
    if (d !== day) {
      day = d;
      dayRequests = 0;
      dayTokens = 0;
    }
    minute = minute.filter((r) => t - r.at < 60_000);
    if (hdrTokens && t >= hdrTokens.until) hdrTokens = undefined;
    if (hdrRequests && t >= hdrRequests.until) hdrRequests = undefined;
  };
  const minuteTokens = () => minute.reduce((s, r) => s + r.tokens, 0);
  const minuteWait = (t: number) => (minute.length ? Math.max(1, Math.ceil((minute[0].at + 60_000 - t) / 1000)) : 1);

  return {
    admit(estimated) {
      const t = now();
      roll(t);
      if (nonFreePlan && guard.enabled) {
        return {
          ok: false,
          code: "non_free_plan",
          message:
            "Your Groq organisation reports limits above the free plan, so usage might be billed. Scholara has stopped AI requests. Use a Groq organisation on the free plan, or set AI_ALLOW_NON_FREE_PLAN=1 if you accept that.",
        };
      }
      if (active.size >= 1) return { ok: false, code: "busy", message: "Another answer is still being written. Wait for it to finish or stop it.", retryAfter: 2 };
      if (t < blockedUntil) {
        const counter: LimitCounter = blockedScope === "day" ? "requests_per_day" : "tokens_per_minute";
        return { ok: false, code: "local_limit", counter, retryAfter: Math.ceil((blockedUntil - t) / 1000), message: "Groq's free-tier limit was reached." };
      }
      const deny = (counter: LimitCounter, retryAfter: number): Admission => ({ ok: false, code: "local_limit", counter, retryAfter, message: "Groq's free-tier limit would be exceeded." });
      if (dayRequests + 1 > limits.requestsPerDay || (hdrRequests && hdrRequests.remaining < 1)) {
        return deny("requests_per_day", hdrRequests ? Math.ceil((hdrRequests.until - t) / 1000) : secondsToUtcMidnight(t));
      }
      if (dayTokens + estimated > limits.tokensPerDay) return deny("tokens_per_day", secondsToUtcMidnight(t));
      if (minute.length + 1 > limits.requestsPerMinute) return deny("requests_per_minute", minuteWait(t));
      if (estimated > limits.tokensPerMinute) return deny("tokens_per_minute", 60);
      if (minuteTokens() + estimated > limits.tokensPerMinute) return deny("tokens_per_minute", minuteWait(t));
      if (hdrTokens && estimated > hdrTokens.remaining) return deny("tokens_per_minute", Math.max(1, Math.ceil((hdrTokens.until - t) / 1000)));
      const r: Reservation = { id: nextId++, tokens: estimated, at: t };
      minute.push(r);
      active.add(r.id);
      dayRequests++;
      dayTokens += estimated;
      return { ok: true, reservation: r };
    },
    settle(r, actual) {
      if (!active.delete(r.id)) return;
      roll(now());
      if (actual === null || !Number.isFinite(actual) || actual < 0) return;
      // Only adjust today's count if the reservation was made today.
      if (utcDay(r.at) === day) dayTokens = Math.max(0, dayTokens - r.tokens + actual);
      r.tokens = actual;
    },
    release(r) {
      if (!active.delete(r.id)) return;
      if (utcDay(r.at) === day) dayTokens = Math.max(0, dayTokens - r.tokens);
      r.tokens = 0;
    },
    observeHeaders(h) {
      if (!h) return;
      const t = now();
      const limReq = num(h, "x-ratelimit-limit-requests");
      const limTok = num(h, "x-ratelimit-limit-tokens");
      const remReq = num(h, "x-ratelimit-remaining-requests");
      const remTok = num(h, "x-ratelimit-remaining-tokens");
      const resetReq = parseDuration(h.get("x-ratelimit-reset-requests"));
      const resetTok = parseDuration(h.get("x-ratelimit-reset-tokens"));
      // Groq documents x-ratelimit-*-requests as the per-day request limit and x-ratelimit-*-tokens as the per-minute token limit.
      if (limReq !== undefined && limReq > 0) limits.requestsPerDay = Math.min(ceiling.requestsPerDay, limReq);
      if (limTok !== undefined && limTok > 0) limits.tokensPerMinute = Math.min(ceiling.tokensPerMinute, limTok);
      if (guard.enabled && ((limTok ?? 0) > guard.maxTokensPerMinute || (limReq ?? 0) > guard.maxRequestsPerDay)) nonFreePlan = true;
      if (remReq !== undefined) hdrRequests = { remaining: remReq, until: t + 1000 * (resetReq ?? secondsToUtcMidnight(t)) };
      if (remTok !== undefined) hdrTokens = { remaining: remTok, until: t + 1000 * (resetTok ?? 60) };
    },
    blockFor(seconds, scope) {
      const until = now() + Math.max(1, seconds) * 1000;
      if (until > blockedUntil) {
        blockedUntil = until;
        blockedScope = scope;
      }
    },
    warnings(warnAt = 0.8) {
      roll(now());
      const out: LimitWarning[] = [];
      const reqLimit = limits.requestsPerDay;
      const reqUsed = hdrRequests ? Math.max(dayRequests, reqLimit - hdrRequests.remaining) : dayRequests;
      if (reqUsed >= warnAt * reqLimit) out.push({ counter: "requests_per_day", used: reqUsed, limit: reqLimit });
      if (dayTokens >= warnAt * limits.tokensPerDay) out.push({ counter: "tokens_per_day", used: dayTokens, limit: limits.tokensPerDay });
      return out;
    },
    snapshot() {
      roll(now());
      return {
        limits: { ...limits },
        usedToday: { requests: dayRequests, tokens: dayTokens },
        usedLastMinute: { requests: minute.length, tokens: minuteTokens() },
        headerRemaining: { requests: hdrRequests?.remaining, tokens: hdrTokens?.remaining },
        nonFreePlan,
        active: active.size,
      };
    },
  };
}
