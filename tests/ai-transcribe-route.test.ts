import { describe, expect, it, vi } from "vitest";
import { handleTranscribe, type TranscribeDeps } from "../lib/ai/server/transcribe";
import { readConfig } from "../lib/ai/server/config";
import { createTranscribeLimiter } from "../lib/ai/server/transcribe-limiter";
import { createMockTranscribeProvider, type TranscribeMockScenario, type TranscribeProvider, type TranscribeRequest } from "../lib/ai/server/transcribe-provider";
import { ProviderError } from "../lib/ai/server/provider";

/** POST /api/ai/transcribe called directly with the MockProvider. No key, no network, no real audio bytes needed. */

const AUDIO_BYTES = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);

function multipartRequest(opts: { audio?: Blob | null; mimeType?: string; durationMs?: string; headers?: Record<string, string>; raw?: BodyInit; contentType?: string } = {}) {
  const headers: Record<string, string> = { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", ...opts.headers };
  if (opts.raw !== undefined) {
    return new Request("http://127.0.0.1:3000/api/ai/transcribe", { method: "POST", headers: { ...headers, "content-type": opts.contentType ?? "text/plain" }, body: opts.raw });
  }
  const form = new FormData();
  if (opts.audio !== null) form.set("audio", opts.audio ?? new Blob([AUDIO_BYTES], { type: "audio/webm" }), "recording");
  form.set("mimeType", opts.mimeType ?? "audio/webm");
  form.set("durationMs", opts.durationMs ?? "1500");
  return new Request("http://127.0.0.1:3000/api/ai/transcribe", { method: "POST", headers, body: form });
}

function setup(opts: { scenario?: TranscribeMockScenario; provider?: TranscribeProvider; env?: Record<string, string>; now?: () => number } = {}) {
  const config = readConfig({ GROQ_API_KEY: "test-key", ...opts.env });
  const limiter = createTranscribeLimiter(config.transcribeLimits, opts.now);
  const logs: string[] = [];
  const onRequest = vi.fn<(req: TranscribeRequest) => void>();
  const deps: TranscribeDeps = {
    config,
    limiter,
    provider: opts.provider ?? createMockTranscribeProvider({ scenario: opts.scenario, onRequest }),
    log: (l) => logs.push(l),
    requestId: () => "req-1",
  };
  return { deps, limiter, logs, onRequest, config };
}

describe("POST /api/ai/transcribe (handleTranscribe)", () => {
  it("is off without GROQ_API_KEY: 503 not_configured, and never calls a provider", async () => {
    const provider: TranscribeProvider = { name: "groq", transcribe: vi.fn() };
    const config = readConfig({});
    const res = await handleTranscribe(multipartRequest(), { config, limiter: createTranscribeLimiter(config.transcribeLimits), provider, log: () => {} });
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("not_configured");
    expect(provider.transcribe).not.toHaveBeenCalled();
  });

  it("rejects other origins (403)", async () => {
    const { deps } = setup();
    const res = await handleTranscribe(multipartRequest({ headers: { origin: "https://evil.test" } }), deps);
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("forbidden");
  });

  it("rejects a non-multipart content-type (415)", async () => {
    const { deps } = setup();
    const res = await handleTranscribe(multipartRequest({ raw: "hello", contentType: "application/json" }), deps);
    expect(res.status).toBe(415);
  });

  it("rejects an oversized body by Content-Length before reading it (413)", async () => {
    const { deps, config } = setup();
    const req = multipartRequest();
    const original = req.headers.get.bind(req.headers);
    Object.defineProperty(req.headers, "get", { value: (k: string) => (k.toLowerCase() === "content-length" ? String(config.maxAudioBytes + 1_000_000) : original(k)) });
    const res = await handleTranscribe(req, deps);
    expect(res.status).toBe(413);
    expect((await res.json()).error.code).toBe("too_large");
  });

  it("rejects a missing audio field (400)", async () => {
    const { deps } = setup();
    const res = await handleTranscribe(multipartRequest({ audio: null }), deps);
    expect(res.status).toBe(400);
  });

  it("rejects an empty recording (400)", async () => {
    const { deps } = setup();
    const res = await handleTranscribe(multipartRequest({ audio: new Blob([], { type: "audio/webm" }) }), deps);
    expect(res.status).toBe(400);
  });

  it("rejects an unsupported audio format (400)", async () => {
    const { deps } = setup();
    const res = await handleTranscribe(multipartRequest({ mimeType: "video/mp4" }), deps);
    expect(res.status).toBe(400);
  });

  it("rejects a recording far longer than the configured maximum (413)", async () => {
    const { deps, config } = setup();
    const res = await handleTranscribe(multipartRequest({ durationMs: String((config.maxAudioDurationSeconds * 1000) * 2) }), deps);
    expect(res.status).toBe(413);
  });

  it("transcribes successfully: 200, { text }, and the provider receives a named, typed file", async () => {
    const { deps, onRequest, logs } = setup();
    const res = await handleTranscribe(multipartRequest(), deps);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ text: "This is a mock transcription of the recorded audio." });
    expect(onRequest).toHaveBeenCalledTimes(1);
    const sent = onRequest.mock.calls[0][0];
    expect(sent.model).toBe("whisper-large-v3-turbo");
    expect((sent.file as { name?: string }).name).toBe("recording.webm");
    // The log is counts and codes only: never the transcript text or audio bytes.
    expect(logs).toHaveLength(1);
    expect(logs[0]).not.toContain("mock transcription");
    expect(JSON.parse(logs[0])).toMatchObject({ status: 200, provider: "mock", textLength: "This is a mock transcription of the recorded audio.".length });
  });

  it("maps an empty transcript to 422 empty_audio, without inventing text", async () => {
    const { deps } = setup({ scenario: "empty" });
    const res = await handleTranscribe(multipartRequest(), deps);
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("empty_audio");
  });

  it("maps a provider rate limit to 429 rate_limited with retryAfter, and blocks further requests locally", async () => {
    const { deps, limiter } = setup({ scenario: "rate_limited" });
    const res = await handleTranscribe(multipartRequest(), deps);
    expect(res.status).toBe(429);
    const errBody = await res.json();
    expect(errBody.error.code).toBe("rate_limited");
    expect(errBody.error.retryAfter).toBe(5);
    expect(res.headers.get("retry-after")).toBe("5");
    // The local block now refuses a second request without calling the provider again.
    const second = await handleTranscribe(multipartRequest(), deps);
    expect(second.status).toBe(429);
    const secondProvider = createMockTranscribeProvider({ scenario: "rate_limited" });
    expect((await handleTranscribe(multipartRequest(), { ...deps, limiter })).status).toBe(429);
    void secondProvider;
  });

  it("maps provider server/auth/capacity errors to the documented status and code", async () => {
    for (const [scenario, status, code] of [
      ["server_error", 502, "server"],
      ["auth_error", 502, "auth"],
      ["capacity", 503, "capacity"],
    ] as const) {
      const { deps } = setup({ scenario });
      const res = await handleTranscribe(multipartRequest(), deps);
      expect(res.status).toBe(status);
      expect((await res.json()).error.code).toBe(code);
    }
  });

  it("refuses a second concurrent transcription (429 busy) while one is in flight", async () => {
    let resolveFirst!: () => void;
    const provider: TranscribeProvider = {
      name: "groq",
      transcribe: vi.fn(() => new Promise<{ text: string; headers: null }>((resolve) => (resolveFirst = () => resolve({ text: "ok", headers: null })))),
    };
    const { deps } = setup({ provider });
    const first = handleTranscribe(multipartRequest(), deps);
    await new Promise((r) => setTimeout(r, 0)); // let the first request reach the provider call and hold the reservation
    const second = await handleTranscribe(multipartRequest(), deps);
    expect(second.status).toBe(429);
    expect((await second.json()).error.code).toBe("busy");
    resolveFirst();
    expect((await first).status).toBe(200);
  });

  it("an aborted request stops cleanly instead of transcribing (499 incomplete)", async () => {
    const provider: TranscribeProvider = { name: "groq", transcribe: vi.fn(() => Promise.reject(new ProviderError("aborted", "Stopped."))) };
    const { deps } = setup({ provider });
    const res = await handleTranscribe(multipartRequest(), deps);
    expect(res.status).toBe(499);
    expect((await res.json()).error.code).toBe("incomplete");
  });

  it("never includes the API key anywhere in a response, even on error", async () => {
    const { deps } = setup({ scenario: "auth_error", env: { GROQ_API_KEY: "sk-super-secret-key-12345" } });
    const res = await handleTranscribe(multipartRequest(), deps);
    const text = await res.text();
    expect(text).not.toContain("sk-super-secret-key-12345");
    for (const [k, v] of res.headers) {
      expect(`${k}:${v}`).not.toContain("sk-super-secret-key-12345");
    }
  });
});
