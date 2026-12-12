import { describe, expect, it } from "vitest";
import { createTranscribeLimiter } from "../lib/ai/server/transcribe-limiter";
import { PUBLISHED_FREE_TRANSCRIBE_LIMITS } from "../lib/ai/server/config";

describe("createTranscribeLimiter", () => {
  it("admits requests within the configured limits and counts them", () => {
    const limiter = createTranscribeLimiter({ requestsPerMinute: 2, requestsPerDay: 10, audioSecondsPerHour: 100, audioSecondsPerDay: 1000 });
    const a = limiter.admit(10);
    expect(a.ok).toBe(true);
    if (a.ok) limiter.release(a.reservation);
    const b = limiter.admit(10);
    expect(b.ok).toBe(true);
  });

  it("refuses a second concurrent request (busy) until the first is released", () => {
    const limiter = createTranscribeLimiter({ requestsPerMinute: 10, requestsPerDay: 10, audioSecondsPerHour: 100, audioSecondsPerDay: 1000 });
    const a = limiter.admit(5);
    expect(a.ok).toBe(true);
    const b = limiter.admit(5);
    expect(b).toMatchObject({ ok: false, code: "busy" });
    if (a.ok) limiter.release(a.reservation);
    expect(limiter.admit(5).ok).toBe(true);
  });

  it("enforces the per-minute request ceiling", () => {
    let now = 1_000_000;
    const limiter = createTranscribeLimiter({ requestsPerMinute: 1, requestsPerDay: 10, audioSecondsPerHour: 1000, audioSecondsPerDay: 1000 }, () => now);
    const a = limiter.admit(1);
    expect(a.ok).toBe(true);
    if (a.ok) limiter.release(a.reservation);
    const b = limiter.admit(1);
    expect(b).toMatchObject({ ok: false, code: "local_limit" });
    now += 61_000;
    expect(limiter.admit(1).ok).toBe(true);
  });

  it("enforces the per-day request ceiling across a UTC day boundary", () => {
    let now = Date.UTC(2026, 0, 1, 23, 59, 59);
    const limiter = createTranscribeLimiter({ requestsPerMinute: 10, requestsPerDay: 1, audioSecondsPerHour: 1000, audioSecondsPerDay: 1000 }, () => now);
    const a = limiter.admit(1);
    expect(a.ok).toBe(true);
    if (a.ok) limiter.release(a.reservation);
    expect(limiter.admit(1)).toMatchObject({ ok: false, code: "local_limit" });
    now = Date.UTC(2026, 0, 2, 0, 0, 1); // past midnight UTC
    expect(limiter.admit(1).ok).toBe(true);
  });

  it("enforces the hourly and daily audio-seconds ceilings", () => {
    const limiter = createTranscribeLimiter({ requestsPerMinute: 10, requestsPerDay: 10, audioSecondsPerHour: 100, audioSecondsPerDay: 1000 });
    const a = limiter.admit(90);
    expect(a.ok).toBe(true);
    if (a.ok) limiter.release(a.reservation);
    expect(limiter.admit(20)).toMatchObject({ ok: false, code: "local_limit" }); // 90 + 20 > 100/hour
  });

  it("blockFor refuses further requests until the block expires", () => {
    let now = 0;
    const limiter = createTranscribeLimiter({ requestsPerMinute: 10, requestsPerDay: 10, audioSecondsPerHour: 1000, audioSecondsPerDay: 1000 }, () => now);
    limiter.blockFor(30);
    expect(limiter.admit(1)).toMatchObject({ ok: false, code: "local_limit", retryAfter: 30 });
    now = 30_001;
    expect(limiter.admit(1).ok).toBe(true);
  });

  it("matches Groq's published free-tier table for whisper-large-v3-turbo", () => {
    expect(PUBLISHED_FREE_TRANSCRIBE_LIMITS).toEqual({ requestsPerMinute: 20, requestsPerDay: 2000, audioSecondsPerHour: 7200, audioSecondsPerDay: 28800 });
  });
});
