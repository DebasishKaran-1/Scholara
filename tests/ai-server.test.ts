import { APIConnectionError, APIError, APIUserAbortError } from "groq-sdk";
import { describe, expect, it } from "vitest";
import { checkAccess, TOKEN_HEADER } from "../lib/ai/server/access";
import { DEFAULT_MODEL, PUBLISHED_FREE_LIMITS, readConfig } from "../lib/ai/server/config";
import { createGroqProvider, type GroqLikeClient, toProviderError } from "../lib/ai/server/groq";
import { createLimiter, parseDuration, utcDay } from "../lib/ai/server/limiter";
import { type LogEntry, redactedLogLine } from "../lib/ai/server/log";
import { createMockProvider, mockAnswer } from "../lib/ai/server/mock";
import { ProviderError, type ProviderEvent } from "../lib/ai/server/provider";
import { parseChatBody } from "../lib/ai/server/validate";
import { DEFAULT_BUDGET } from "../lib/ai/budget";

const guard = { enabled: true, maxTokensPerMinute: 8000, maxRequestsPerDay: 1000 };
const collect = async (it: AsyncIterable<ProviderEvent>) => {
  const out: ProviderEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
};

describe("readConfig", () => {
  it("is off without a key, groq with a key, mock only when asked", () => {
    expect(readConfig({}).mode).toBe("off");
    expect(readConfig({ GROQ_API_KEY: "  " }).mode).toBe("off");
    const g = readConfig({ GROQ_API_KEY: "gsk_test" });
    expect(g).toMatchObject({ mode: "groq", apiKey: "gsk_test", chatModel: DEFAULT_MODEL, reasoningEffort: "low", limits: PUBLISHED_FREE_LIMITS, budget: DEFAULT_BUDGET });
    expect(g.guard.enabled).toBe(true);
    const m = readConfig({ AI_PROVIDER: "mock", GROQ_API_KEY: "gsk_x" });
    expect(m.mode).toBe("mock");
    expect(m.apiKey).toBeUndefined();
  });

  it("reads limits, budgets, models and the guard switch, ignoring invalid numbers", () => {
    const c = readConfig({
      GROQ_API_KEY: "k",
      AI_LIMIT_TPM: "6000",
      AI_LIMIT_RPD: "abc",
      AI_MAX_INPUT_TOKENS: "3000",
      AI_MAX_COMPLETION_TOKENS: "10",
      AI_CHAT_MODEL: "openai/gpt-oss-20b",
      AI_ALLOW_NON_FREE_PLAN: "1",
      AI_REASONING_EFFORT: "medium",
      AI_ALLOWED_ORIGINS: "http://a.test, http://b.test",
    });
    expect(c.limits.tokensPerMinute).toBe(6000);
    expect(c.limits.requestsPerDay).toBe(1000);
    expect(c.budget).toEqual({ maxInputTokens: 3000, maxCompletionTokens: 1500 });
    expect(c.chatModel).toBe("openai/gpt-oss-20b");
    expect(c.synthesisModel).toBe("openai/gpt-oss-20b");
    expect(c.guard.enabled).toBe(false);
    expect(c.reasoningEffort).toBe("medium");
    expect(c.allowedOrigins).toEqual(["http://a.test", "http://b.test"]);
  });
});

describe("checkAccess", () => {
  const cfg = { allowedOrigins: [] as string[] };
  const h = (o: Record<string, string>) => new Headers({ "content-type": "application/json", host: "127.0.0.1:3000", ...o });
  it("accepts same-origin JSON requests and requests without an Origin (curl)", () => {
    expect(checkAccess(h({ origin: "http://127.0.0.1:3000", "sec-fetch-site": "same-origin" }), cfg)).toBeNull();
    expect(checkAccess(h({}), cfg)).toBeNull();
  });
  it("rejects other origins, cross-site fetches and non-JSON bodies", () => {
    expect(checkAccess(h({ origin: "https://evil.test" }), cfg)).toMatchObject({ status: 403, code: "forbidden" });
    expect(checkAccess(h({ "sec-fetch-site": "cross-site" }), cfg)).toMatchObject({ status: 403 });
    expect(checkAccess(h({ origin: "not a url" }), cfg)).toMatchObject({ status: 403 });
    expect(checkAccess(new Headers({ "content-type": "text/plain", host: "x" }), cfg)).toMatchObject({ status: 415 });
    expect(checkAccess(h({ origin: "http://a.test" }), { allowedOrigins: ["http://a.test"] })).toBeNull();
  });
  it("checks the optional local token", () => {
    const withToken = { allowedOrigins: [], accessToken: "s3cret" };
    expect(checkAccess(h({}), withToken)).toMatchObject({ status: 403 });
    expect(checkAccess(h({ [TOKEN_HEADER]: "wrong" }), withToken)).toMatchObject({ status: 403 });
    expect(checkAccess(h({ [TOKEN_HEADER]: "s3cret" }), withToken)).toBeNull();
  });
});

describe("parseChatBody", () => {
  const ok = { question: " Why? ", scope: "document", history: [{ role: "user", text: "hi" }], passages: [{ kind: "pdf", label: "A  (2020)", text: " t ", ref: { sourceId: "S1", fileId: "f", page: 2 } }], omitted: 3 };
  it("accepts a valid body, trimming and dropping unknown fields", () => {
    const r = parseChatBody({ ...ok, extra: 1 }, DEFAULT_BUDGET);
    expect(r).toEqual({
      ok: true,
      body: { question: "Why?", scope: "document", history: [{ role: "user", text: "hi" }], passages: [{ kind: "pdf", cls: "pdf_text", label: "A (2020)", text: "t", ref: { sourceId: "S1", fileId: "f", page: 2 } }], omitted: 3, task: "chat" }, // M4-C: a coherent class is always set
    });
  });
  it("rejects malformed bodies", () => {
    for (const bad of [null, [], { ...ok, question: "" }, { ...ok, scope: "world" }, { ...ok, passages: "x" }, { ...ok, passages: [{ ...ok.passages[0], kind: "web" }] }, { ...ok, passages: [{ ...ok.passages[0], ref: { page: 0 } }] }, { ...ok, history: [{ role: "system", text: "x" }] }]) {
      expect(parseChatBody(bad, DEFAULT_BUDGET).ok).toBe(false);
    }
  });
  it("enforces size caps independent of any estimate", () => {
    expect(parseChatBody({ ...ok, question: "q".repeat(5000) }, DEFAULT_BUDGET)).toMatchObject({ ok: false, status: 413 });
    const many = Array.from({ length: 41 }, () => ok.passages[0]);
    expect(parseChatBody({ ...ok, passages: many }, DEFAULT_BUDGET)).toMatchObject({ ok: false, status: 413 });
    const huge = [{ ...ok.passages[0], text: "x".repeat(40000) }];
    expect(parseChatBody({ ...ok, passages: huge }, DEFAULT_BUDGET)).toMatchObject({ ok: false, status: 413, code: "too_large" });
  });
});

describe("limiter", () => {
  const limits = { requestsPerMinute: 3, requestsPerDay: 5, tokensPerMinute: 8000, tokensPerDay: 20000 };
  const clock = (start = Date.UTC(2026, 11, 8, 12)) => {
    let t = start;
    return { now: () => t, advance: (ms: number) => (t += ms) };
  };

  it("parses Groq reset durations", () => {
    expect(parseDuration("2m59.56s")).toBeCloseTo(179.56);
    expect(parseDuration("7.66s")).toBeCloseTo(7.66);
    expect(parseDuration("1h2m3s")).toBe(3723);
    expect(parseDuration("120ms")).toBeCloseTo(0.12);
    expect(parseDuration("12")).toBe(12);
    expect(parseDuration("")).toBeUndefined();
    expect(parseDuration("soon")).toBeUndefined();
  });

  it("allows one request at a time", () => {
    const c = clock();
    const l = createLimiter(limits, guard, c.now);
    const a = l.admit(1000);
    expect(a.ok).toBe(true);
    expect(l.admit(1000)).toMatchObject({ ok: false, code: "busy" });
    if (a.ok) l.settle(a.reservation, 500);
    expect(l.admit(1000).ok).toBe(true);
  });

  it("reserves, then settles to reported usage or keeps the reservation when usage is unknown", () => {
    const c = clock();
    const l = createLimiter(limits, guard, c.now);
    const a = l.admit(6000);
    if (!a.ok) throw new Error();
    l.settle(a.reservation, 1200);
    expect(l.snapshot().usedToday.tokens).toBe(1200);
    c.advance(61_000);
    const b = l.admit(6000);
    if (!b.ok) throw new Error();
    l.settle(b.reservation, null);
    expect(l.snapshot().usedToday.tokens).toBe(7200);
    c.advance(61_000);
    const r = l.admit(3000);
    if (!r.ok) throw new Error();
    l.release(r.reservation);
    expect(l.snapshot().usedToday).toEqual({ requests: 3, tokens: 7200 });
  });

  it("enforces tokens per minute and per day, requests per minute and per day", () => {
    const c = clock();
    const l = createLimiter({ requestsPerMinute: 3, requestsPerDay: 6, tokensPerMinute: 8000, tokensPerDay: 10000 }, guard, c.now);
    expect(l.admit(9000)).toMatchObject({ ok: false, code: "local_limit", counter: "tokens_per_minute" });
    const run = (t: number) => {
      const a = l.admit(t);
      if (a.ok) l.settle(a.reservation, t);
      return a;
    };
    expect(run(5000).ok).toBe(true);
    expect(run(4000)).toMatchObject({ ok: false, counter: "tokens_per_minute" });
    c.advance(61_000);
    for (let i = 0; i < 3; i++) expect(run(100).ok).toBe(true);
    expect(run(100)).toMatchObject({ ok: false, counter: "requests_per_minute" });
    c.advance(61_000);
    expect(run(4000).ok).toBe(true);
    expect(run(2000)).toMatchObject({ ok: false, counter: "tokens_per_day" });
    expect(run(500).ok).toBe(true);
    c.advance(61_000);
    expect(run(10)).toMatchObject({ ok: false, counter: "requests_per_day" });
    expect(l.snapshot().usedToday).toEqual({ requests: 6, tokens: 9800 });
  });

  it("resets the day at UTC midnight", () => {
    const c = clock(Date.UTC(2026, 11, 8, 23, 59, 30));
    const l = createLimiter({ ...limits, requestsPerDay: 1 }, guard, c.now);
    const a = l.admit(10);
    if (a.ok) l.settle(a.reservation, 10);
    const denied = l.admit(10);
    expect(denied).toMatchObject({ ok: false, counter: "requests_per_day" });
    if (!denied.ok) expect(denied.retryAfter).toBe(30);
    c.advance(31_000);
    expect(utcDay(c.now())).toBe("2026-12-09");
    expect(l.admit(10).ok).toBe(true);
  });

  it("takes limits and remaining allowance from Groq's headers, never above the configured limits", () => {
    const c = clock();
    const l = createLimiter(limits, guard, c.now);
    l.observeHeaders(new Headers({ "x-ratelimit-limit-requests": "800", "x-ratelimit-limit-tokens": "6000", "x-ratelimit-remaining-tokens": "500", "x-ratelimit-reset-tokens": "7.5s", "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "2m" }));
    const s = l.snapshot();
    // Configured: 5 requests/day, 8,000 tokens/minute. Groq reports 800/day (higher: ignored) and 6,000/minute (lower: used).
    expect(s.limits.requestsPerDay).toBe(5);
    expect(s.limits.tokensPerMinute).toBe(6000);
    expect(l.admit(100)).toMatchObject({ ok: false, counter: "requests_per_day", retryAfter: 120 });
    c.advance(121_000);
    expect(l.admit(1000).ok).toBe(true);
  });

  it("security: provider-reported limits never raise limits configured lower (guard on or off)", () => {
    const lowered = { requestsPerMinute: 10, requestsPerDay: 100, tokensPerMinute: 4000, tokensPerDay: 50000 };
    for (const g of [guard, { ...guard, enabled: false }]) {
      const l = createLimiter(lowered, g);
      l.observeHeaders(new Headers({ "x-ratelimit-limit-requests": "1000", "x-ratelimit-limit-tokens": "8000" }));
      expect(l.snapshot().limits).toEqual(lowered);
      // A later, lower report tightens; a later, higher one only returns as far as the configured value.
      l.observeHeaders(new Headers({ "x-ratelimit-limit-tokens": "3000" }));
      expect(l.snapshot().limits.tokensPerMinute).toBe(3000);
      l.observeHeaders(new Headers({ "x-ratelimit-limit-tokens": "250000" }));
      expect(l.snapshot().limits.tokensPerMinute).toBe(4000);
      expect(l.admit(4001)).toMatchObject({ ok: false });
    }
  });

  it("stops when the remaining token allowance reported by Groq is too small", () => {
    const c = clock();
    const l = createLimiter(limits, guard, c.now);
    l.observeHeaders(new Headers({ "x-ratelimit-remaining-tokens": "500", "x-ratelimit-reset-tokens": "7.5s" }));
    expect(l.admit(1000)).toMatchObject({ ok: false, counter: "tokens_per_minute", retryAfter: 8 });
    c.advance(8000);
    expect(l.admit(1000).ok).toBe(true);
  });

  it("free-plan guard: limits above the free plan stop requests; the opt-out disables it", () => {
    const l = createLimiter(limits, guard);
    l.observeHeaders(new Headers({ "x-ratelimit-limit-tokens": "250000" }));
    expect(l.admit(10)).toMatchObject({ ok: false, code: "non_free_plan" });
    const off = createLimiter(limits, { ...guard, enabled: false });
    off.observeHeaders(new Headers({ "x-ratelimit-limit-tokens": "250000" }));
    expect(off.admit(10).ok).toBe(true);
  });

  it("blocks after a Groq 429 for the time Groq gave", () => {
    const c = clock();
    const l = createLimiter(limits, guard, c.now);
    l.blockFor(30, "minute");
    expect(l.admit(10)).toMatchObject({ ok: false, code: "local_limit", retryAfter: 30 });
    c.advance(30_000);
    expect(l.admit(10).ok).toBe(true);
  });

  it("warns at 80% of the daily counters", () => {
    const c = clock();
    const l = createLimiter({ ...limits, tokensPerDay: 10000 }, guard, c.now);
    const a = l.admit(8000);
    if (a.ok) l.settle(a.reservation, 8000);
    expect(l.warnings()).toEqual([{ counter: "tokens_per_day", used: 8000, limit: 10000 }]);
  });
});

describe("redacted log line", () => {
  it("contains only allowed fields and never content", () => {
    const secret = { question: "SECRET QUESTION", passage: "SECRET PASSAGE", title: "SECRET TITLE", apiKey: "gsk_SECRET", sourceId: "src-SECRET" };
    const entry = { requestId: "r1", model: "openai/gpt-oss-120b", provider: "groq", status: 200, finish: "stop", passages: 3, omitted: 1, historyTurns: 0, citations: 2, flags: 0, estimatedTokens: 5000, inputTokens: 10, outputTokens: 20, usageEstimated: false, durationMs: 5, ...secret } as LogEntry;
    const line = redactedLogLine(entry);
    expect(line).not.toMatch(/SECRET/);
    expect(JSON.parse(line)).toMatchObject({ event: "scholara.ai.chat", requestId: "r1", citations: 2, status: 200 });
  });
});

describe("MockProvider", () => {
  const req = { model: "m", system: "s", user: "[P1] (PDF) A\ntext\n\n[P2] (PDF) B\nmore", maxCompletionTokens: 100, reasoningEffort: "low" as const };
  it("streams a deterministic answer that cites passages in the prompt, then usage and finish", async () => {
    const s = await createMockProvider().open(req, new AbortController().signal);
    const ev = await collect(s.events);
    const text = ev.filter((e) => e.type === "text").map((e) => (e as { text: string }).text).join("");
    expect(text).toBe(mockAnswer(req.user, "default"));
    expect(text).toContain("[P1]");
    expect(ev.at(-1)).toEqual({ type: "finish", reason: "stop" });
    expect(ev.some((e) => e.type === "usage")).toBe(true);
    expect(s.headers?.get("x-ratelimit-limit-tokens")).toBe("8000");
  });
  it("refuses in error scenarios with typed errors", async () => {
    const sig = new AbortController().signal;
    await expect(createMockProvider({ scenario: "rate_limited" }).open(req, sig)).rejects.toMatchObject({ kind: "rate_limited", opts: { retryAfter: 30 } });
    await expect(createMockProvider({ scenario: "capacity" }).open(req, sig)).rejects.toMatchObject({ kind: "capacity" });
    await expect(createMockProvider({ scenario: "server_error" }).open(req, sig)).rejects.toMatchObject({ kind: "server" });
  });
  it("stops when aborted", async () => {
    const ac = new AbortController();
    const s = await createMockProvider({ scenario: "slow", delayMs: 20 }).open(req, ac.signal);
    const it = s.events[Symbol.asyncIterator]();
    await it.next();
    ac.abort();
    await expect(it.next()).rejects.toMatchObject({ kind: "aborted" });
  });
});

describe("GroqProvider (fake client, no network)", () => {
  const fakeClient = (chunks: unknown[], opts: { headers?: Record<string, string>; throwOnOpen?: unknown; throwMidway?: unknown } = {}) => {
    const calls: { params: Record<string, unknown>; signal?: AbortSignal }[] = [];
    const client: GroqLikeClient = {
      chat: {
        completions: {
          create(params, options) {
            calls.push({ params, signal: options?.signal });
            return {
              async withResponse() {
                if (opts.throwOnOpen) throw opts.throwOnOpen;
                async function* data() {
                  for (const [i, c] of chunks.entries()) {
                    if (opts.throwMidway && i === 1) throw opts.throwMidway;
                    yield c;
                  }
                }
                return { data: data(), response: new Response(null, { headers: opts.headers ?? {} }) };
              },
            };
          },
        },
      },
    };
    return { client, calls };
  };
  const req = { model: "openai/gpt-oss-120b", system: "sys", user: "usr", maxCompletionTokens: 1500, reasoningEffort: "low" as const };

  it("sends a streaming chat completion with the configured model and limits, and no tools or documents", async () => {
    const { client, calls } = fakeClient([]);
    const ac = new AbortController();
    await createGroqProvider(client).open(req, ac.signal);
    expect(calls[0].params).toEqual({
      model: "openai/gpt-oss-120b",
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "usr" },
      ],
      stream: true,
      max_completion_tokens: 1500,
      reasoning_effort: "low",
    });
    expect(calls[0].signal).toBe(ac.signal);
  });

  it("maps chunks to text, usage (x_groq.usage) and finish, ignoring reasoning", async () => {
    const chunks = [
      { choices: [{ delta: { content: "Hello " }, finish_reason: null }] },
      { choices: [{ delta: { reasoning: "secret thoughts" }, finish_reason: null }] },
      { choices: [{ delta: { content: "world" }, finish_reason: "stop" }], x_groq: { usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 } } },
    ];
    const { client } = fakeClient(chunks, { headers: { "x-ratelimit-remaining-tokens": "7000" } });
    const s = await createGroqProvider(client).open(req, new AbortController().signal);
    expect(s.headers?.get("x-ratelimit-remaining-tokens")).toBe("7000");
    expect(await collect(s.events)).toEqual([
      { type: "text", text: "Hello " },
      { type: "text", text: "world" },
      { type: "usage", inputTokens: 120, outputTokens: 30 },
      { type: "finish", reason: "stop" },
    ]);
  });

  it("maps SDK errors: 429 with retry-after, 498, 401, 404, 5xx, connection and abort", () => {
    const err = (status: number, headers: Record<string, string> = {}, body: object = {}) => APIError.generate(status, body, "x", new Headers(headers));
    expect(toProviderError(err(429, { "retry-after": "12" }))).toMatchObject({ kind: "rate_limited", opts: { status: 429, retryAfter: 12 } });
    expect(toProviderError(err(498))).toMatchObject({ kind: "capacity" });
    expect(toProviderError(err(401))).toMatchObject({ kind: "auth" });
    expect(toProviderError(err(404))).toMatchObject({ kind: "model_unavailable" });
    expect(toProviderError(err(400, {}, { error: { code: "model_decommissioned", message: "The model has been decommissioned" } }))).toMatchObject({ kind: "model_unavailable" });
    expect(toProviderError(err(400))).toMatchObject({ kind: "bad_request" });
    expect(toProviderError(err(503))).toMatchObject({ kind: "server" });
    expect(toProviderError(new APIConnectionError({ message: "down" }))).toMatchObject({ kind: "network" });
    expect(toProviderError(new APIUserAbortError())).toMatchObject({ kind: "aborted" });
    expect(toProviderError(new Error("?"))).toMatchObject({ kind: "network" });
  });

  it("rejects open() on a refusal and fails the stream on a mid-stream error", async () => {
    const refused = fakeClient([], { throwOnOpen: APIError.generate(429, {}, "x", new Headers({ "retry-after": "3" })) });
    await expect(createGroqProvider(refused.client).open(req, new AbortController().signal)).rejects.toMatchObject({ kind: "rate_limited", opts: { retryAfter: 3 } });
    const broken = fakeClient([{ choices: [{ delta: { content: "a" } }] }, {}], { throwMidway: APIError.generate(500, {}, "x", new Headers()) });
    const s = await createGroqProvider(broken.client).open(req, new AbortController().signal);
    await expect(collect(s.events)).rejects.toBeInstanceOf(ProviderError);
    const groqStop = fakeClient([{ choices: [{ delta: { content: "a" } }] }, { choices: [], x_groq: { error: "stopped" } }]);
    const s2 = await createGroqProvider(groqStop.client).open(req, new AbortController().signal);
    await expect(collect(s2.events)).rejects.toMatchObject({ kind: "server" });
  });
});

describe("MockProvider rate-limit headers", () => {
  it("can omit x-ratelimit-* headers (dev server), except in the non_free_plan scenario", async () => {
    const req = { model: "m", system: "s", user: "u", maxCompletionTokens: 10, reasoningEffort: "low" as const };
    const sig = new AbortController().signal;
    const quiet = await createMockProvider({ rateLimitHeaders: false }).open(req, sig);
    expect(quiet.headers?.get("x-ratelimit-limit-tokens")).toBeNull();
    const paid = await createMockProvider({ scenario: "non_free_plan", rateLimitHeaders: false }).open(req, sig);
    expect(paid.headers?.get("x-ratelimit-limit-tokens")).toBe("250000");
  });
});

describe("limit overrides are QA-only", () => {
  const raised = { AI_LIMIT_RPM: "1000", AI_LIMIT_RPD: "100000", AI_LIMIT_TPM: "1000000", AI_LIMIT_TPD: "10000000" };
  it("against Groq with the guard on, AI_LIMIT_* can lower but never raise the free-tier limits", () => {
    expect(readConfig({ GROQ_API_KEY: "k", ...raised }).limits).toEqual(PUBLISHED_FREE_LIMITS);
    expect(readConfig({ GROQ_API_KEY: "k", AI_LIMIT_TPM: "4000", AI_LIMIT_RPD: "50" }).limits).toMatchObject({ tokensPerMinute: 4000, requestsPerDay: 50 });
    expect(readConfig({ ...raised }).limits).toEqual(PUBLISHED_FREE_LIMITS);
  });
  it("raised values apply only with the mock provider (QA) or when the operator turned the guard off", () => {
    expect(readConfig({ AI_PROVIDER: "mock", ...raised }).limits.tokensPerMinute).toBe(1000000);
    expect(readConfig({ GROQ_API_KEY: "k", AI_ALLOW_NON_FREE_PLAN: "1", ...raised }).limits.tokensPerMinute).toBe(1000000);
  });
});
