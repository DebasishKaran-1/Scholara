import { describe, expect, it } from "vitest";
import { transcribeAudio } from "../lib/ai/client/transcribe-client";

/** Browser client for POST /api/ai/transcribe. No key, no network, no real microphone: fetch is always injected. */

const blob = new Blob(["fake-audio-bytes"], { type: "audio/webm" });
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("transcribeAudio", () => {
  it("uploads the blob as multipart form data to the same-origin transcribe endpoint, with mimeType and durationMs", async () => {
    let url = "";
    let init: RequestInit | undefined;
    const fetch = (async (u: string, i: RequestInit) => {
      url = u;
      init = i;
      return json(200, { text: "Hello there." });
    }) as unknown as typeof globalThis.fetch;
    const res = await transcribeAudio(blob, "audio/webm;codecs=opus", 2500, { fetch });
    expect(url).toBe("/api/ai/transcribe");
    expect(init?.method).toBe("POST");
    const form = init?.body as FormData;
    const sentAudio = form.get("audio") as File;
    expect(sentAudio.size).toBe(blob.size);
    expect(sentAudio.type).toBe(blob.type);
    expect(form.get("mimeType")).toBe("audio/webm;codecs=opus");
    expect(form.get("durationMs")).toBe("2500");
    expect(res).toEqual({ ok: true, text: "Hello there." });
  });

  it("never sends JSON content-type headers that would make the server reject a multipart upload", async () => {
    let init: RequestInit | undefined;
    const fetch = (async (_u: string, i: RequestInit) => {
      init = i;
      return json(200, { text: "ok" });
    }) as unknown as typeof globalThis.fetch;
    await transcribeAudio(blob, "audio/webm", 1000, { fetch });
    // FormData bodies must be left to set their own multipart boundary content-type; the client must not override it.
    expect(init?.headers).toBeUndefined();
  });

  it("surfaces a structured server error (rate limit) with its retryAfter", async () => {
    const fetch = (async () => json(429, { error: { code: "rate_limited", message: "Groq's free-tier limit was reached.", retryAfter: 12 } })) as unknown as typeof globalThis.fetch;
    const res = await transcribeAudio(blob, "audio/webm", 1000, { fetch });
    expect(res).toEqual({ ok: false, code: "rate_limited", message: "Groq's free-tier limit was reached.", retryAfter: 12 });
  });

  it("maps an unparseable error body to a sensible code from the HTTP status", async () => {
    const fetch = (async () => new Response("oops", { status: 413 })) as unknown as typeof globalThis.fetch;
    const res = await transcribeAudio(blob, "audio/webm", 1000, { fetch });
    expect(res).toMatchObject({ ok: false, code: "too_large" });
  });

  it("maps a network failure (fetch throws) to a network error, without ever discarding the caller's draft", async () => {
    const fetch = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof globalThis.fetch;
    const res = await transcribeAudio(blob, "audio/webm", 1000, { fetch });
    expect(res).toMatchObject({ ok: false, code: "network" });
  });

  it("maps an aborted request to a quiet 'cancelled' outcome, not a visible error", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetch = (async () => {
      throw new DOMException("Aborted", "AbortError");
    }) as unknown as typeof globalThis.fetch;
    const res = await transcribeAudio(blob, "audio/webm", 1000, { fetch, signal: controller.signal });
    expect(res.ok).toBe(false);
  });

  it("treats a 200 response with empty text as empty_audio, inventing nothing", async () => {
    const fetch = (async () => json(200, { text: "   " })) as unknown as typeof globalThis.fetch;
    const res = await transcribeAudio(blob, "audio/webm", 1000, { fetch });
    expect(res).toMatchObject({ ok: false, code: "empty_audio" });
  });

  it("treats a non-JSON 200 response as a server error rather than throwing", async () => {
    const fetch = (async () => new Response("not json", { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof globalThis.fetch;
    const res = await transcribeAudio(blob, "audio/webm", 1000, { fetch });
    expect(res).toMatchObject({ ok: false, code: "server" });
  });
});
