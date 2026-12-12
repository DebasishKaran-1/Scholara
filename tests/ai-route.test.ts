import { afterEach, describe, expect, it, vi } from "vitest";
import { START_PAD_BYTES, EventDecoder } from "../lib/ai/events";
import type { AiEvent, ChatRequestBody } from "../lib/ai/types";
import { handleChat, type ChatDeps } from "../lib/ai/server/chat";
import { readConfig } from "../lib/ai/server/config";
import { createLimiter } from "../lib/ai/server/limiter";
import { createMockProvider, type MockScenario } from "../lib/ai/server/mock";
import { type AiProvider, ProviderError } from "../lib/ai/server/provider";
import { MOCK_SCENARIO_HEADER, providerFor } from "../lib/ai/server/runtime";
import { createTranscribeLimiter } from "../lib/ai/server/transcribe-limiter";

/** POST /api/ai/chat called directly with the MockProvider. No key, no network. */

const body = (over: Partial<ChatRequestBody> = {}): ChatRequestBody => ({
  question: "What do the sources say about attention?",
  scope: "document",
  history: [],
  passages: [
    { kind: "pdf", label: "Vaswani (2017), PDF page 4", text: "Attention scales quadratically with length.", ref: { sourceId: "S1", fileId: "pdf-a", page: 4 } },
    { kind: "evidence", label: "Bengio (2003), p. 12", text: "Neural language models generalise.", ref: { sourceId: "S2", evidenceId: "ev-1" } },
  ],
  omitted: 5,
  ...over,
});

const request = (b: unknown = body(), headers: Record<string, string> = {}, signal?: AbortSignal) =>
  new Request("http://127.0.0.1:3000/api/ai/chat", {
    method: "POST",
    headers: { "content-type": "application/json", host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", ...headers },
    body: typeof b === "string" ? b : JSON.stringify(b),
    signal,
  });

function setup(opts: { scenario?: MockScenario; provider?: AiProvider; env?: Record<string, string>; limiterNow?: () => number } = {}) {
  const config = readConfig({ AI_PROVIDER: "mock", ...opts.env });
  const limiter = createLimiter(config.limits, config.guard, opts.limiterNow);
  const logs: string[] = [];
  const sleeps: number[] = [];
  const deps: ChatDeps = {
    config,
    limiter,
    provider: opts.provider ?? createMockProvider({ scenario: opts.scenario }),
    log: (l) => logs.push(l),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    requestId: () => "req-1",
  };
  return { deps, limiter, logs, sleeps };
}

async function readAll(res: Response): Promise<{ events: AiEvent[]; firstLineBytes: number }> {
  const text = await res.text();
  const d = new EventDecoder();
  const events = [...d.push(text), ...d.end()];
  return { events, firstLineBytes: new TextEncoder().encode(text.slice(0, text.indexOf("\n") + 1)).length };
}
const of = <T extends AiEvent["type"]>(ev: AiEvent[], t: T) => ev.filter((e): e is Extract<AiEvent, { type: T }> => e.type === t);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/ai/chat (handleChat)", () => {
  it("is off without GROQ_API_KEY: 503 not_configured, and never calls a provider", async () => {
    const provider: AiProvider = { name: "groq", open: vi.fn() };
    const config = readConfig({});
    const res = await handleChat(request(), { config, limiter: createLimiter(config.limits, config.guard), provider, log: () => {} });
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("not_configured");
    expect(provider.open).not.toHaveBeenCalled();
  });

  it("streams NDJSON with anti-buffering headers: padded start, text, validated citations, done", async () => {
    const { deps, logs, limiter } = setup();
    const res = await handleChat(request(), deps);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/x-ndjson; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(res.headers.get("x-accel-buffering")).toBe("no");
    const { events, firstLineBytes } = await readAll(res);
    expect(firstLineBytes).toBeGreaterThanOrEqual(START_PAD_BYTES);
    expect(events[0]).toMatchObject({ type: "start", requestId: "req-1", model: "openai/gpt-oss-120b", passages: 2, omitted: 5 });
    const text = of(events, "text").map((e) => e.text).join("");
    expect(text).not.toMatch(/\[P\d+\]/);
    expect(of(events, "citation").map((c) => [c.marker, c.ref.fileId ?? c.ref.evidenceId])).toEqual([
      ["P1", "pdf-a"],
      ["P2", "ev-1"],
      ["P1", "pdf-a"],
    ]);
    expect(events.at(-1)).toMatchObject({ type: "done", finish: "stop", usage: { estimated: false } });
    // The log line is redacted and settled usage replaced the reservation.
    expect(logs).toHaveLength(1);
    expect(logs[0]).not.toContain("attention");
    expect(logs[0]).not.toContain("Vaswani");
    expect(JSON.parse(logs[0])).toMatchObject({ status: 200, finish: "stop", citations: 3, usageEstimated: false });
    const done = events.at(-1) as Extract<AiEvent, { type: "done" }>;
    expect(limiter.snapshot().usedToday.tokens).toBe(done.usage.inputTokens + done.usage.outputTokens);
  });

  it("rejects other origins (403), non-JSON (415), malformed bodies (400) and oversized bodies (413)", async () => {
    const { deps } = setup();
    expect((await handleChat(request(body(), { origin: "https://evil.test" }), deps)).status).toBe(403);
    expect((await handleChat(request(body(), { "content-type": "text/plain" }), deps)).status).toBe(415);
    expect((await handleChat(request("{oops"), deps)).status).toBe(400);
    expect((await handleChat(request({ question: "" }), deps)).status).toBe(400);
    const big = "x".repeat(4 * 1024 * 1024 + 10);
    const r = await handleChat(request(body({ question: big })), deps);
    expect(r.status).toBe(413);
  });

  it("rejects context over the free-tier budget with 413 before any provider call", async () => {
    const provider: AiProvider = { name: "mock", open: vi.fn() };
    const { deps } = setup({ provider });
    const passages = Array.from({ length: 10 }, (_, i) => ({ kind: "pdf" as const, label: `L${i}`, text: "word ".repeat(400), ref: { fileId: "f", page: i + 1 } }));
    const res = await handleChat(request(body({ passages })), deps);
    expect(res.status).toBe(413);
    expect((await res.json()).error.code).toBe("too_large");
    expect(provider.open).not.toHaveBeenCalled();
  });

  it("requires the optional local token when configured", async () => {
    const { deps } = setup({ env: { SCHOLARA_AI_TOKEN: "tok" } });
    expect((await handleChat(request(), deps)).status).toBe(403);
    expect((await handleChat(request(body(), { "x-scholara-ai-token": "tok" }), deps)).status).toBe(200);
  });

  it("Groq 429 with a long retry-after: HTTP 429 with Retry-After, and later requests wait locally", async () => {
    const { deps, sleeps } = setup({ scenario: "rate_limited" });
    const res = await handleChat(request(), deps);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("30");
    expect((await res.json()).error).toMatchObject({ code: "rate_limited", retryAfter: 30 });
    expect(sleeps).toEqual([]);
    const again = await handleChat(request(), { ...deps, provider: createMockProvider() });
    expect(again.status).toBe(429);
    expect((await again.json()).error.code).toBe("local_limit");
  });

  it("Groq 429 with a short retry-after is retried once after waiting; success streams normally", async () => {
    let calls = 0;
    const ok = createMockProvider();
    const provider: AiProvider = {
      name: "mock",
      async open(req, signal) {
        if (calls++ === 0) throw new ProviderError("rate_limited", "429", { status: 429, retryAfter: 2 });
        return ok.open(req, signal);
      },
    };
    const { deps, sleeps } = setup({ provider });
    const res = await handleChat(request(), deps);
    expect(res.status).toBe(200);
    expect(sleeps).toEqual([2000]);
    expect(calls).toBe(2);
    expect((await readAll(res)).events.at(-1)).toMatchObject({ type: "done", finish: "stop" });
  });

  it("498 capacity is not retried (503); 5xx is retried once (then 502)", async () => {
    const cap = setup({ scenario: "capacity" });
    const r1 = await handleChat(request(), cap.deps);
    expect(r1.status).toBe(503);
    expect((await r1.json()).error.code).toBe("capacity");
    expect(cap.sleeps).toEqual([]);
    const srv = setup({ scenario: "server_error" });
    const r2 = await handleChat(request(), srv.deps);
    expect(r2.status).toBe(502);
    expect(srv.sleeps).toEqual([1000]);
    // A failed request counts as a request but uses no tokens.
    expect(srv.limiter.snapshot().usedToday).toEqual({ requests: 1, tokens: 0 });
  });

  it("free-plan guard: limits above the free plan stop the request (403) and later ones", async () => {
    const { deps } = setup({ scenario: "non_free_plan" });
    const res = await handleChat(request(), deps);
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("non_free_plan");
    const again = await handleChat(request(), { ...deps, provider: createMockProvider() });
    expect(again.status).toBe(403);
  });

  it("an incomplete stream ends with an error event and keeps the full reservation", async () => {
    const { deps, limiter } = setup({ scenario: "cutoff" });
    const { events } = await readAll(await handleChat(request(), deps));
    expect(of(events, "error")[0]).toMatchObject({ code: "incomplete" });
    expect(events.at(-1)).toMatchObject({ type: "done", finish: "error", usage: { estimated: true } });
    const done = events.at(-1) as Extract<AiEvent, { type: "done" }>;
    expect(limiter.snapshot().usedToday.tokens).toBe(done.usage.inputTokens + done.usage.outputTokens);
  });

  it("a mid-stream failure keeps the text so far and reports an error", async () => {
    const { deps } = setup({ scenario: "stream_error" });
    const { events } = await readAll(await handleChat(request(), deps));
    expect(of(events, "text").length).toBeGreaterThan(0);
    expect(of(events, "error")[0].code).toBe("incomplete");
    expect(events.at(-1)).toMatchObject({ type: "done", finish: "error" });
  });

  it("finish reason length and missing usage are reported", async () => {
    const len = await readAll(await handleChat(request(), setup({ scenario: "length" }).deps));
    expect(len.events.at(-1)).toMatchObject({ type: "done", finish: "length" });
    const nu = await readAll(await handleChat(request(), setup({ scenario: "no_usage" }).deps));
    expect(nu.events.at(-1)).toMatchObject({ type: "done", finish: "stop", usage: { estimated: true } });
  });

  it("unknown markers and invented references are flagged, not cited", async () => {
    const { events } = await readAll(await handleChat(request(), setup({ scenario: "bad_markers" }).deps));
    expect(of(events, "citation")).toEqual([]);
    expect(of(events, "flag").map((f) => f.reason)).toEqual(["unknown_marker", "free_text_reference"]);
  });

  it("Stop: aborting the request ends the stream as 'aborted' and stops the provider", async () => {
    const ac = new AbortController();
    let providerSignal: AbortSignal | undefined;
    const slow = createMockProvider({ scenario: "slow", delayMs: 30 });
    const provider: AiProvider = {
      name: "mock",
      open: (req, signal) => {
        providerSignal = signal;
        return slow.open(req, signal);
      },
    };
    const { deps, limiter } = setup({ provider });
    const res = await handleChat(request(body(), {}, ac.signal), deps);
    const reader = res.body!.getReader();
    const dec = new EventDecoder();
    const td = new TextDecoder();
    const got: AiEvent[] = [];
    while (!got.some((e) => e.type === "text")) {
      const { value } = await reader.read();
      got.push(...dec.push(td.decode(value)));
    }
    ac.abort();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      got.push(...dec.push(td.decode(value)));
    }
    expect(providerSignal?.aborted).toBe(true);
    expect(got.at(-1)).toMatchObject({ type: "done", finish: "aborted", usage: { estimated: true } });
    const stopped = got.at(-1) as Extract<AiEvent, { type: "done" }>;
    expect(limiter.snapshot().usedToday.tokens).toBe(stopped.usage.inputTokens + stopped.usage.outputTokens);
    expect(limiter.snapshot().active).toBe(0);
  });

  it("one request at a time: a second request while streaming gets 429 busy", async () => {
    const { deps } = setup({ provider: createMockProvider({ scenario: "slow", delayMs: 20 }) });
    const first = await handleChat(request(), deps);
    const second = await handleChat(request(), deps);
    expect(second.status).toBe(429);
    expect((await second.json()).error.code).toBe("busy");
    await first.text();
    expect((await handleChat(request(), deps)).status).toBe(200);
  });

  it("sends a near-limit warning at 80% of the daily allowance", async () => {
    let t = Date.UTC(2026, 11, 8, 12);
    // M4-C: prompt v2 is about 165 estimated tokens longer, so the allowance is sized to keep room for a second request.
    const { deps } = setup({ env: { AI_LIMIT_TPD: "12000" }, limiterNow: () => t });
    const first = await readAll(await handleChat(request(), deps));
    expect(of(first.events, "warning")).toEqual([]);
    const done = first.events.at(-1) as Extract<AiEvent, { type: "done" }>;
    const used = done.usage.inputTokens + done.usage.outputTokens;
    // Bring today's usage to 80% through the limiter itself, in a later minute.
    t += 61_000;
    const r = deps.limiter.admit(1000);
    if (!r.ok) throw new Error("admit failed");
    deps.limiter.settle(r.reservation, 9600 - used);
    t += 61_000;
    const second = await handleChat(request(), deps);
    expect(second.status).toBe(200);
    const w = of((await readAll(second)).events, "warning");
    expect(w).toEqual([{ type: "warning", code: "near_limit", counter: "tokens_per_day", used: expect.any(Number), limit: 12000 }]);
    expect(w[0].used).toBeGreaterThanOrEqual(9600);
  });
});

describe("client headers cannot change server-enforced limits", () => {
  const spoof = {
    "x-ratelimit-limit-tokens": "99999999",
    "x-ratelimit-remaining-tokens": "99999999",
    "x-ratelimit-limit-requests": "99999999",
    "x-ratelimit-remaining-requests": "99999999",
    "retry-after": "0",
    "content-length": "1",
  };
  it("rate-limit headers sent by the browser are ignored by the limiter", async () => {
    // The provider sends no rate-limit headers, so the client is the only possible source of a change.
    const { deps, limiter } = setup({ env: { AI_LIMIT_RPD: "1" }, provider: createMockProvider({ rateLimitHeaders: false }) });
    const before = limiter.snapshot().limits;
    const first = await handleChat(request(body(), spoof), deps);
    expect(first.status).toBe(200);
    await first.text();
    expect(limiter.snapshot().limits).toEqual(before);
    const second = await handleChat(request(body(), spoof), deps);
    expect(second.status).toBe(429);
    expect((await second.json()).error).toMatchObject({ code: "local_limit", counter: "requests_per_day" });
  });

  it("the mock-scenario header is read only in mock mode", () => {
    const groq: AiProvider = { name: "groq", open: vi.fn() };
    const hdr = new Headers({ [MOCK_SCENARIO_HEADER]: "non_free_plan" });
    const transcribeLimiter = createTranscribeLimiter(readConfig({}).transcribeLimits);
    const groqRt = { config: readConfig({ GROQ_API_KEY: "k" }), limiter: createLimiter(readConfig({}).limits, readConfig({}).guard), groq, transcribeLimiter };
    expect(providerFor(groqRt, hdr)).toBe(groq);
    const offRt = { config: readConfig({}), limiter: groqRt.limiter, transcribeLimiter };
    expect(providerFor(offRt, hdr).name).toBe("off");
    const mockRt = { config: readConfig({ AI_PROVIDER: "mock" }), limiter: groqRt.limiter, transcribeLimiter };
    expect(providerFor(mockRt, hdr).name).toBe("mock");
  });
});

describe("A10: aborted streams keep the full reservation", () => {
  it("even when the provider reported usage before the abort", async () => {
    const ac = new AbortController();
    const provider: AiProvider = {
      name: "mock",
      async open(_req, signal) {
        async function* events() {
          yield { type: "text" as const, text: "Partial answer " };
          yield { type: "usage" as const, inputTokens: 10, outputTokens: 5 };
          yield { type: "text" as const, text: "with more text so the tracker releases the first part. " };
          yield { type: "text" as const, text: "And a little more." };
          await new Promise<void>((_, reject) => {
            const stop = () => reject(new ProviderError("aborted", "Stopped."));
            if (signal.aborted) stop();
            else signal.addEventListener("abort", stop, { once: true });
          });
        }
        return { headers: new Headers(), events: events() };
      },
    };
    const { deps, limiter } = setup({ provider });
    const res = await handleChat(request(body(), {}, ac.signal), deps);
    const reader = res.body!.getReader();
    const dec = new EventDecoder();
    const td = new TextDecoder();
    const got: AiEvent[] = [];
    while (!got.some((e) => e.type === "text")) got.push(...dec.push(td.decode((await reader.read()).value)));
    ac.abort();
    for (let r = await reader.read(); !r.done; r = await reader.read()) got.push(...dec.push(td.decode(r.value)));
    const done = got.at(-1) as Extract<AiEvent, { type: "done" }>;
    expect(done).toMatchObject({ type: "done", finish: "aborted", usage: { estimated: true, outputTokens: 1500 } });
    // Reservation = estimated input + max completion tokens; none of it is refunded.
    expect(limiter.snapshot().usedToday.tokens).toBe(done.usage.inputTokens + 1500);
    expect(limiter.snapshot().usedToday.tokens).toBeGreaterThan(15);
    expect(limiter.snapshot().active).toBe(0);
  });
});

describe("route module", () => {
  it("exports maxDuration 300 and runs in mock mode with no key", async () => {
    vi.stubEnv("AI_PROVIDER", "mock");
    vi.stubEnv("GROQ_API_KEY", "");
    vi.resetModules();
    const route = await import("../app/api/ai/chat/route");
    expect(route.maxDuration).toBe(300);
    const res = await route.POST(request(body(), { "x-scholara-mock-scenario": "default" }));
    expect(res.status).toBe(200);
    const { events } = await readAll(res);
    expect(events.at(-1)).toMatchObject({ type: "done", finish: "stop" });
  });
});
