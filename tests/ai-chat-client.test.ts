import { describe, expect, it } from "vitest";
import { fetchAiStatus, streamChat } from "../lib/ai/client/chat-client";
import { endAnswer, initialAnswer, reduceAnswer, sending, toStoredMessage } from "../lib/ai/client/chat-state";
import type { ContextReport, StoredPassage } from "../lib/ai/conversation";
import { encodeEvent, encodeStart } from "../lib/ai/events";
import { readConfig } from "../lib/ai/server/config";
import { aiStatus, handleStatus } from "../lib/ai/server/status";
import type { AiEvent, ChatRequestBody } from "../lib/ai/types";

/** M4-B browser client, answer reducer and status route. No key, no network: fetch is always injected. */

const BODY: ChatRequestBody = { question: "q", scope: "document", history: [], passages: [], omitted: 0 };

const ndjson = (lines: string[], init: ResponseInit = {}) =>
  new Response(
    new ReadableStream({
      start(c) {
        const enc = new TextEncoder();
        // Split every line in two chunks to exercise partial-line joining.
        for (const l of lines) {
          c.enqueue(enc.encode(l.slice(0, 5)));
          c.enqueue(enc.encode(l.slice(5)));
        }
        c.close();
      },
    }),
    { status: 200, headers: { "content-type": "application/x-ndjson" }, ...init },
  );

const collect = async (gen: AsyncGenerator<AiEvent>) => {
  const out: AiEvent[] = [];
  for await (const e of gen) out.push(e);
  return out;
};

const START = encodeStart({ type: "start", requestId: "r", model: "m", passages: 1, omitted: 0 });
const DONE = encodeEvent({ type: "done", finish: "stop", usage: { inputTokens: 1, outputTokens: 1, estimated: false } });

describe("streamChat", () => {
  it("posts JSON to the same-origin chat route and yields the streamed events, joining split lines", async () => {
    let seen: RequestInit | undefined;
    let url = "";
    const fetch = (async (u: string, init: RequestInit) => {
      url = u;
      seen = init;
      return ndjson([START, encodeEvent({ type: "text", text: "Hello" }), DONE]);
    }) as unknown as typeof globalThis.fetch;
    const ev = await collect(streamChat(BODY, { fetch }));
    expect(url).toBe("/api/ai/chat");
    expect(seen?.method).toBe("POST");
    expect((seen?.headers as Record<string, string>)["content-type"]).toBe("application/json");
    expect(JSON.stringify(seen?.headers)).not.toMatch(/groq|key|authorization/i);
    expect(ev.map((e) => e.type)).toEqual(["start", "text", "done"]);
  });

  it("turns a JSON error response into one error event with retryAfter and counter", async () => {
    const fetch = (async () =>
      new Response(JSON.stringify({ error: { code: "rate_limited", message: "Groq's free-tier limit was reached.", retryAfter: 42, counter: "tokens_per_minute" } }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "42" },
      })) as unknown as typeof globalThis.fetch;
    expect(await collect(streamChat(BODY, { fetch }))).toEqual([{ type: "error", code: "rate_limited", message: "Groq's free-tier limit was reached.", retryAfter: 42, counter: "tokens_per_minute" }]);
  });

  it("falls back to the HTTP status and Retry-After header when the body is not JSON", async () => {
    const fetch = (async () => new Response("oops", { status: 429, headers: { "retry-after": "7" } })) as unknown as typeof globalThis.fetch;
    const [e] = await collect(streamChat(BODY, { fetch }));
    expect(e).toMatchObject({ type: "error", code: "rate_limited", retryAfter: 7 });
    const fetch2 = (async () => new Response("x", { status: 500 })) as unknown as typeof globalThis.fetch;
    expect((await collect(streamChat(BODY, { fetch: fetch2 })))[0]).toMatchObject({ code: "server" });
  });

  it("reports a network failure, and an unexpected 200 response", async () => {
    const fail = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof globalThis.fetch;
    expect((await collect(streamChat(BODY, { fetch: fail })))[0]).toMatchObject({ type: "error", code: "network" });
    const html = (async () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } })) as unknown as typeof globalThis.fetch;
    expect((await collect(streamChat(BODY, { fetch: html })))[0]).toMatchObject({ type: "error", code: "server" });
  });

  it("adds an incomplete error when the stream ends without done", async () => {
    const fetch = (async () => ndjson([START, encodeEvent({ type: "text", text: "Half" })])) as unknown as typeof globalThis.fetch;
    const ev = await collect(streamChat(BODY, { fetch }));
    expect(ev.at(-1)).toMatchObject({ type: "error", code: "incomplete" });
  });

  it("ends quietly when the user stops (aborted before or during the request)", async () => {
    const ac = new AbortController();
    ac.abort();
    const fetch = (async (_u: string, init: RequestInit) => {
      if (init.signal?.aborted) throw new DOMException("aborted", "AbortError");
      return ndjson([START]);
    }) as unknown as typeof globalThis.fetch;
    expect(await collect(streamChat(BODY, { fetch, signal: ac.signal }))).toEqual([]);
  });
});

describe("fetchAiStatus", () => {
  it("returns the status, a denial message, or null when the server cannot be asked", async () => {
    const ok = (async () => Response.json({ available: true, provider: "groq", model: "openai/gpt-oss-120b", maxInputTokens: 5000, extra: "ignored" })) as unknown as typeof fetch;
    expect(await fetchAiStatus({ fetch: ok })).toEqual({ status: { available: true, provider: "groq", model: "openai/gpt-oss-120b", maxInputTokens: 5000 } });
    const denied = (async () => Response.json({ error: { code: "forbidden", message: "The local AI access token is missing or wrong." } }, { status: 403 })) as unknown as typeof fetch;
    expect(await fetchAiStatus({ fetch: denied })).toEqual({ denied: "The local AI access token is missing or wrong." });
    const down = (async () => {
      throw new TypeError("x");
    }) as unknown as typeof fetch;
    expect(await fetchAiStatus({ fetch: down })).toBeNull();
    const bad = (async () => Response.json({ nope: 1 })) as unknown as typeof fetch;
    expect(await fetchAiStatus({ fetch: bad })).toBeNull();
  });
});

describe("GET /api/ai/status (read-only, no secrets)", () => {
  const get = (headers: Record<string, string> = {}) => new Request("http://127.0.0.1:3000/api/ai/status", { headers: { host: "127.0.0.1:3000", ...headers } });
  const SECRET = "gsk_live_SECRET_VALUE_123";

  it("returns only the allow-listed fields and never the key, token, limits or origins", async () => {
    const config = readConfig({ GROQ_API_KEY: SECRET, SCHOLARA_AI_TOKEN: "tok-SECRET", AI_ALLOWED_ORIGINS: "http://x.test", AI_LIMIT_TPM: "100" });
    const res = handleStatus(get({ "x-scholara-ai-token": "tok-SECRET" }), config);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    expect(text).not.toMatch(/SECRET|gsk_|tok-|x\.test|"100"|:100\b|limit|apiKey|accessToken|origins|guard/i);
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(["available", "maxInputTokens", "model", "provider"]);
    expect(JSON.parse(text)).toEqual({ available: true, provider: "groq", model: "openai/gpt-oss-120b", maxInputTokens: 5000 });
  });

  it("reports AI off without a key, and mock in mock mode", () => {
    expect(aiStatus(readConfig({}))).toEqual({ available: false, provider: null, model: null, maxInputTokens: 5000 });
    expect(aiStatus(readConfig({ AI_PROVIDER: "mock" }))).toMatchObject({ available: true, provider: "mock" });
  });

  it("applies the same-origin and token checks, without requiring a JSON body", async () => {
    const config = readConfig({ AI_PROVIDER: "mock" });
    expect(handleStatus(get(), config).status).toBe(200);
    expect(handleStatus(get({ "sec-fetch-site": "cross-site" }), config).status).toBe(403);
    expect(handleStatus(get({ origin: "http://evil.test" }), config).status).toBe(403);
    const withToken = readConfig({ AI_PROVIDER: "mock", SCHOLARA_AI_TOKEN: "t" });
    expect(handleStatus(get(), withToken).status).toBe(403);
    expect(handleStatus(get({ "x-scholara-ai-token": "t" }), withToken).status).toBe(200);
  });

  it("changes nothing: repeated calls give identical answers", async () => {
    const config = readConfig({ AI_PROVIDER: "mock" });
    const a = await handleStatus(get(), config).text();
    const b = await handleStatus(get(), config).text();
    expect(a).toBe(b);
  });
});

describe("answer reducer", () => {
  const sent: StoredPassage[] = [
    { marker: "P1", kind: "pdf", label: "Vaswani (2017), PDF page 4", ref: { sourceId: "S1", fileId: "f", page: 4 }, quote: "Attention scales." },
    { marker: "P2", kind: "draft", label: "Your draft “d”", ref: { documentId: "d" }, quote: "My words." },
  ];
  const report = { scope: "document", sent, omitted: 0, anchors: 0, historyTurns: 0, selectionShortened: false, emptyDocument: false, researchMatched: true, pdfLibrary: "ready", estimatedInputTokens: 10, skipped: {} } as unknown as ContextReport;
  const run = (events: AiEvent[], s = sending(initialAnswer())) => events.reduce((acc, e) => reduceAnswer(acc, e, sent), s);
  const start = (passages = 2): AiEvent => ({ type: "start", requestId: "r", model: "m", passages, omitted: 0 });

  it("moves through the phases and builds text, citations with Scholara's snapshot, and flags", () => {
    const s = run([
      start(),
      { type: "text", text: "Claim." },
      { type: "citation", marker: "P1", at: 6, kind: "pdf", ref: { page: 4, fileId: "f", sourceId: "S1" }, label: "Vaswani (2017), PDF page 4" },
      { type: "flag", reason: "free_text_reference", raw: "(Smith, 2020)", at: 6 },
      { type: "warning", code: "near_limit", counter: "tokens_per_day", used: 170000, limit: 200000 },
      { type: "done", finish: "stop", usage: { inputTokens: 5, outputTokens: 2, estimated: false } },
    ]);
    expect(s.phase).toBe("finished");
    expect(s.status).toBe("complete");
    expect(s.citations[0]).toMatchObject({ marker: "P1", quote: "Attention scales.", ref: { sourceId: "S1", fileId: "f", page: 4 } });
    expect(s.flags).toHaveLength(1);
    expect(s.warnings).toHaveLength(1);
    expect(s.mismatch).toBe(false);
  });

  it("does not trust the snapshot mapping when the server's passage count differs or the ids do not match", () => {
    const a = run([start(1), { type: "citation", marker: "P1", at: 0, kind: "pdf", ref: sent[0].ref, label: sent[0].label }]);
    expect(a.mismatch).toBe(true);
    expect(a.citations[0].quote).toBe("");
    const b = run([start(2), { type: "citation", marker: "P1", at: 0, kind: "pdf", ref: { sourceId: "S9" }, label: sent[0].label }]);
    expect(b.citations[0]).toMatchObject({ quote: "", ref: { sourceId: "S9" } });
  });

  it("maps finish reasons and errors to statuses, keeping partial text", () => {
    expect(run([start(), { type: "text", text: "x" }, { type: "done", finish: "length", usage: { inputTokens: 1, outputTokens: 1, estimated: true } }]).status).toBe("incomplete");
    expect(run([start(), { type: "done", finish: "aborted", usage: { inputTokens: 1, outputTokens: 1, estimated: true } }]).status).toBe("stopped");
    const err = run([{ type: "error", code: "rate_limited", message: "m", retryAfter: 30, counter: "requests_per_minute" }]);
    expect(endAnswer(err, false)).toMatchObject({ status: "error", error: { code: "rate_limited", retryAfter: 30 } });
    expect(endAnswer(run([start(), { type: "text", text: "part" }]), true)).toMatchObject({ status: "stopped", text: "part" });
    expect(endAnswer(run([start(), { type: "text", text: "part" }, { type: "error", code: "incomplete", message: "m" }]), false).status).toBe("incomplete");
  });

  it("ignores events after it has finished", () => {
    const done = run([start(), { type: "done", finish: "stop", usage: { inputTokens: 1, outputTokens: 1, estimated: true } }]);
    expect(reduceAnswer(done, { type: "text", text: "late" }, sent)).toBe(done);
  });

  it("produces a stored message with the context report and AI origin", () => {
    const s = run([start(), { type: "text", text: "a" }, { type: "done", finish: "stop", usage: { inputTokens: 1, outputTokens: 1, estimated: false } }]);
    const m = toStoredMessage(s, { id: "m1", createdAt: 1, report });
    expect(m).toMatchObject({ id: "m1", role: "assistant", origin: "ai", status: "complete", scope: "document", context: { passages: 2, omitted: 0, report } });
  });
});

describe("local reply (B-D3): never an AI answer, never research content", () => {
  it("states that nothing was sent, gives only counted reasons, and quotes no record", async () => {
    const { localReplyText, LOCAL_REPLY_INTRO } = await import("../lib/ai/client/local-reply");
    const report = {
      scope: "document",
      documentId: "d1",
      sent: [{ marker: "P1", kind: "source", label: "Vaswani et al. (2017)", ref: { sourceId: "S1" }, quote: "Attention is all you need" }],
      omitted: 0,
      anchors: 0,
      historyTurns: 0,
      selectionShortened: false,
      emptyDocument: true,
      researchMatched: false,
      pdfLibrary: "loading",
      estimatedInputTokens: 0,
      skipped: { pdfsWithoutText: 2, pdfsOfDeletedSources: 0, evidenceOfMissingSources: 1, deletedSources: 1, pdfsNotSearched: 3, outsideProject: { sources: 4, evidence: 0, files: 0 }, duplicates: 0 },
    } as unknown as ContextReport;
    const text = localReplyText(report);
    expect(text.startsWith(LOCAL_REPLY_INTRO)).toBe(true);
    expect(text).toMatch(/did not send this question to the AI/);
    expect(text).toMatch(/This document is empty\./);
    expect(text).toMatch(/4 library sources are not attached/);
    expect(text).toMatch(/2 PDFs have no extracted text/);
    expect(text).toMatch(/3 PDFs were not searched because the PDF library is still loading/);
    // No titles, labels, quotes, citations or page references: nothing that could read as a finding.
    expect(text).not.toMatch(/Vaswani|Attention is all|\(\w+, \d{4}\)|\bp\. ?\d|\[P\d+\]/);
  });
});
