import { readEvents } from "../events";
import type { AiErrorBody, AiErrorCode, AiEvent, AiStatus, ChatRequestBody } from "../types";

/**
 * Browser client for the AI routes (M4-B). Same-origin only; sends no secrets (the Groq key never leaves the server).
 *
 * `streamChat` turns every outcome into AiEvents, so the caller has one code path:
 * - a streamed answer: the server's events, as they arrive;
 * - an error before streaming (403, 413, 429, 503...): one `error` event from the JSON body, with retryAfter/counter;
 * - a network failure: one `error` event with code "network";
 * - a stream that ends without `done`: an `error` event with code "incomplete";
 * - Stop (the signal aborts): the generator simply ends; the caller marks the answer as stopped.
 * The browser never retries automatically (free tier; the server already retries once before streaming, A9).
 */

export const CHAT_ENDPOINT = "/api/ai/chat";
export const STATUS_ENDPOINT = "/api/ai/status";

const CODES: ReadonlySet<AiErrorCode> = new Set([
  "not_configured",
  "forbidden",
  "bad_request",
  "too_large",
  "busy",
  "local_limit",
  "rate_limited",
  "capacity",
  "non_free_plan",
  "auth",
  "model_unavailable",
  "server",
  "network",
  "incomplete",
]);

export interface ClientOptions {
  fetch?: typeof fetch;
  signal?: AbortSignal;
}

type ErrorEvent = Extract<AiEvent, { type: "error" }>;

async function errorFromResponse(res: Response): Promise<ErrorEvent> {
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
  return {
    type: "error",
    code,
    message: typeof e?.message === "string" && e.message ? e.message : `The AI request failed (HTTP ${res.status}).`,
    ...(retryAfter !== undefined ? { retryAfter } : {}),
    ...(e?.counter ? { counter: e.counter } : {}),
  };
}

const aborted = (signal?: AbortSignal, e?: unknown) => signal?.aborted === true || (e instanceof DOMException && e.name === "AbortError");

export async function* streamChat(body: ChatRequestBody, opts: ClientOptions = {}): AsyncGenerator<AiEvent> {
  const doFetch = opts.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(CHAT_ENDPOINT, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: opts.signal, cache: "no-store" });
  } catch (e) {
    if (aborted(opts.signal, e)) return;
    yield { type: "error", code: "network", message: "Could not reach Scholara's server. Check that it is running and try again." };
    return;
  }
  const type = res.headers.get("content-type") ?? "";
  if (!res.ok || !type.includes("ndjson") || !res.body) {
    if (aborted(opts.signal)) return;
    yield res.ok ? { type: "error", code: "server", message: "The server sent an unexpected response." } : await errorFromResponse(res);
    return;
  }
  let done = false;
  try {
    for await (const ev of readEvents(res.body, opts.signal)) {
      if (ev.type === "done") done = true;
      yield ev;
    }
  } catch (e) {
    if (aborted(opts.signal, e)) return;
    yield { type: "error", code: "network", message: "The connection was lost before the answer finished. The text so far is kept." };
    return;
  }
  if (!done && !aborted(opts.signal)) yield { type: "error", code: "incomplete", message: "The answer ended before it was finished. The text so far is kept." };
}

/** Reads /api/ai/status. Returns null when the server cannot be asked (the panel then finds out on the first question). */
export async function fetchAiStatus(opts: ClientOptions = {}): Promise<{ status: AiStatus } | { denied: string } | null> {
  try {
    const res = await (opts.fetch ?? fetch)(STATUS_ENDPOINT, { method: "GET", signal: opts.signal, cache: "no-store" });
    if (res.status === 403) return { denied: (await errorFromResponse(res)).message };
    if (!res.ok) return null;
    const v = (await res.json()) as Partial<AiStatus>;
    if (typeof v.available !== "boolean" || typeof v.maxInputTokens !== "number") return null;
    return { status: { available: v.available, provider: v.provider === "groq" || v.provider === "mock" ? v.provider : null, model: typeof v.model === "string" ? v.model : null, maxInputTokens: v.maxInputTokens } };
  } catch {
    return null;
  }
}
