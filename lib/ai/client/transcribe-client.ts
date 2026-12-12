import type { AiErrorBody, AiErrorCode } from "../types";

/**
 * Browser client for POST /api/ai/transcribe (voice-to-text). Same-origin only; sends no secrets — the Groq key never
 * leaves the server. Mirrors the error handling of lib/ai/client/chat-client.ts, but for one plain JSON response
 * instead of a stream.
 */

export const TRANSCRIBE_ENDPOINT = "/api/ai/transcribe";

export type TranscribeOutcome = { ok: true; text: string } | { ok: false; code: AiErrorCode; message: string; retryAfter?: number };

export interface TranscribeClientOptions {
  fetch?: typeof fetch;
  signal?: AbortSignal;
}

const CODES: ReadonlySet<AiErrorCode> = new Set([
  "not_configured",
  "forbidden",
  "bad_request",
  "too_large",
  "busy",
  "local_limit",
  "rate_limited",
  "capacity",
  "auth",
  "model_unavailable",
  "server",
  "network",
  "incomplete",
  "empty_audio",
]);

async function errorFromResponse(res: Response): Promise<{ code: AiErrorCode; message: string; retryAfter?: number }> {
  let body: Partial<AiErrorBody> | null = null;
  try {
    body = (await res.json()) as Partial<AiErrorBody>;
  } catch {
    /* not JSON */
  }
  const e = body?.error;
  const code: AiErrorCode = e && CODES.has(e.code as AiErrorCode) ? (e.code as AiErrorCode) : res.status === 413 ? "too_large" : res.status === 429 ? "rate_limited" : "server";
  const header = Number(res.headers.get("retry-after"));
  const retryAfter = typeof e?.retryAfter === "number" && e.retryAfter > 0 ? e.retryAfter : Number.isFinite(header) && header > 0 ? header : undefined;
  return { code, message: typeof e?.message === "string" && e.message ? e.message : `The transcription request failed (HTTP ${res.status}).`, ...(retryAfter !== undefined ? { retryAfter } : {}) };
}

/**
 * Uploads one recorded audio blob and returns its transcript, or a typed failure. `mimeType` is sent alongside the
 * blob so the server can pick the right extension even when the blob's own `.type` is empty (seen on some browsers).
 */
export async function transcribeAudio(blob: Blob, mimeType: string, durationMs: number, opts: TranscribeClientOptions = {}): Promise<TranscribeOutcome> {
  const doFetch = opts.fetch ?? fetch;
  const form = new FormData();
  form.set("audio", blob, "recording");
  form.set("mimeType", mimeType);
  form.set("durationMs", String(Math.round(durationMs)));
  let res: Response;
  try {
    res = await doFetch(TRANSCRIBE_ENDPOINT, { method: "POST", body: form, signal: opts.signal, cache: "no-store" });
  } catch (e) {
    if (opts.signal?.aborted || (e instanceof DOMException && e.name === "AbortError")) return { ok: false, code: "incomplete", message: "Cancelled." };
    return { ok: false, code: "network", message: "Could not reach Scholara's server. Check that it is running and try again." };
  }
  if (!res.ok) {
    const err = await errorFromResponse(res);
    return { ok: false, ...err };
  }
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return { ok: false, code: "server", message: "The server sent an unexpected response." };
  }
  const text = (data as Partial<{ text: string }>)?.text;
  if (typeof text !== "string" || !text.trim()) return { ok: false, code: "empty_audio", message: "No speech was detected in that recording." };
  return { ok: true, text };
}
