import "server-only";
import type { TranscribeLimits } from "./config";
import { utcDay } from "./limiter";

/**
 * Free-tier limiter for POST /api/ai/transcribe, the same spirit as lib/ai/server/limiter.ts but for Whisper's own
 * units: requests and audio-seconds, not tokens. Groq's limits are the real ceiling (it answers 429 on its own); this
 * exists only to avoid hitting that 429 with a clear local message. Counters are in-memory and per server instance.
 *
 * One transcription at a time, independent of the chat limiter: the two use different Groq models with separate
 * allowances, so a transcription in flight does not block a chat answer or vice versa.
 */

export interface TranscribeReservation {
  readonly id: number;
  readonly seconds: number;
  readonly at: number;
}

export type TranscribeAdmission =
  | { ok: true; reservation: TranscribeReservation }
  | { ok: false; code: "busy" | "local_limit"; message: string; retryAfter?: number };

export interface TranscribeLimiter {
  admit(estimatedSeconds: number): TranscribeAdmission;
  /** The request failed before Groq was called, or after: it still counts as a request either way. */
  release(r: TranscribeReservation): void;
  blockFor(seconds: number): void;
}

export function createTranscribeLimiter(limits: TranscribeLimits, now: () => number = Date.now): TranscribeLimiter {
  let day = utcDay(now());
  let dayRequests = 0;
  let daySeconds = 0;
  /** Per-request entries kept for an hour; the last-minute and last-hour counts are derived by age. */
  let hour: TranscribeReservation[] = [];
  const active = new Set<number>();
  let nextId = 1;
  let blockedUntil = 0;

  const roll = (t: number) => {
    const d = utcDay(t);
    if (d !== day) {
      day = d;
      dayRequests = 0;
      daySeconds = 0;
    }
    hour = hour.filter((r) => t - r.at < 3_600_000);
  };
  const inLastMinute = (t: number) => hour.filter((r) => t - r.at < 60_000);
  const minuteWait = (t: number) => {
    const m = inLastMinute(t);
    return m.length ? Math.max(1, Math.ceil((m[0].at + 60_000 - t) / 1000)) : 1;
  };
  const hourWait = (t: number) => (hour.length ? Math.max(1, Math.ceil((hour[0].at + 3_600_000 - t) / 1000)) : 1);
  const secondsToUtcMidnight = (t: number) => Math.ceil((Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth(), new Date(t).getUTCDate() + 1) - t) / 1000);

  return {
    admit(estimatedSeconds) {
      const t = now();
      roll(t);
      if (active.size >= 1) return { ok: false, code: "busy", message: "Another recording is still being transcribed. Wait for it to finish.", retryAfter: 2 };
      if (t < blockedUntil) return { ok: false, code: "local_limit", message: "Groq's free-tier limit for voice transcription was reached.", retryAfter: Math.ceil((blockedUntil - t) / 1000) };
      if (dayRequests + 1 > limits.requestsPerDay) return { ok: false, code: "local_limit", message: "Today's free-tier transcription limit was reached.", retryAfter: secondsToUtcMidnight(t) };
      if (daySeconds + estimatedSeconds > limits.audioSecondsPerDay) return { ok: false, code: "local_limit", message: "Today's free-tier transcription limit was reached.", retryAfter: secondsToUtcMidnight(t) };
      if (inLastMinute(t).length + 1 > limits.requestsPerMinute) return { ok: false, code: "local_limit", message: "Too many transcriptions in the last minute. Try again shortly.", retryAfter: minuteWait(t) };
      const hourSeconds = hour.reduce((s, r) => s + r.seconds, 0);
      if (hourSeconds + estimatedSeconds > limits.audioSecondsPerHour) return { ok: false, code: "local_limit", message: "The hourly free-tier transcription limit was reached.", retryAfter: hourWait(t) };
      const r: TranscribeReservation = { id: nextId++, seconds: estimatedSeconds, at: t };
      hour.push(r);
      active.add(r.id);
      dayRequests++;
      daySeconds += estimatedSeconds;
      return { ok: true, reservation: r };
    },
    release(r) {
      active.delete(r.id);
    },
    blockFor(seconds) {
      const until = now() + Math.max(1, seconds) * 1000;
      if (until > blockedUntil) blockedUntil = until;
    },
  };
}
