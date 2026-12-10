import "server-only";
import { estimateTokens } from "../budget";
import { createCitationTracker } from "../citations";
import { encodeEvent, encodeStart } from "../events";
import { promptFor } from "../prompt";
import type { AiErrorBody, AiErrorCode, AiEvent, FinishReason, LimitCounter, UsageReport } from "../types";
import { checkAccess } from "./access";
import type { AiServerConfig } from "./config";
import type { Limiter, Reservation } from "./limiter";
import { consoleSink, type LogEntry, type LogSink, redactedLogLine } from "./log";
import { buildManifest, buildPrompt } from "./passages";
import { type AiProvider, ProviderError, type ProviderStream } from "./provider";
import { parseChatBody } from "./validate";

/**
 * POST /api/ai/chat, independent of Next.js so it can be tested with plain Request objects.
 *
 * Order of work: configured? → access checks → body size → validation → manifest and prompt → free-tier limiter →
 * open the provider (with the retry policy) → stream NDJSON events. Everything that can fail before generation is
 * answered with a plain JSON error and a real HTTP status (403, 413, 429, 503...). Once streaming has begun, failures
 * arrive as an `error` event and the stream ends.
 */

export interface ChatDeps {
  config: AiServerConfig;
  limiter: Limiter;
  /** The provider to use for this request. */
  provider: AiProvider;
  log?: LogSink;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  requestId?: () => string;
}

const STREAM_HEADERS = {
  "Content-Type": "application/x-ndjson; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
} as const;

const MESSAGES: Partial<Record<AiErrorCode, string>> = {
  not_configured: "AI is not set up. Add GROQ_API_KEY to the server's .env.local and restart Scholara.",
  rate_limited: "Groq's free-tier limit was reached.",
  capacity: "Groq is busy right now. Try again later.",
  auth: "Groq rejected the API key. Check GROQ_API_KEY on the server.",
  model_unavailable: "The configured Groq model is not available. Check AI_CHAT_MODEL; Groq retires models from time to time.",
  server: "Groq had a problem answering. Try again.",
  network: "Could not reach Groq. Check the connection and try again.",
  bad_request: "Groq could not process this request.",
};

const NON_FREE_PLAN_MESSAGE =
  "Your Groq organisation reports limits above the free plan, so usage might be billed. Scholara has stopped AI requests. Use a Groq organisation on the free plan, or set AI_ALLOW_NON_FREE_PLAN=1 if you accept that.";

function jsonError(status: number, code: AiErrorCode, message: string, extra: { retryAfter?: number; counter?: LimitCounter } = {}): Response {
  const body: AiErrorBody = { error: { code, message, ...extra } };
  const headers: Record<string, string> = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  if (extra.retryAfter !== undefined) headers["Retry-After"] = String(Math.max(1, Math.ceil(extra.retryAfter)));
  return new Response(JSON.stringify(body), { status, headers });
}

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new ProviderError("aborted", "Stopped."));
      },
      { once: true },
    );
  });

async function readBody(req: Request, max: number): Promise<{ ok: true; text: string } | { ok: false }> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return { ok: false };
  if (!req.body) return { ok: true, text: "" };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return { ok: false };
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    all.set(c, off);
    off += c.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(all) };
}

export async function handleChat(req: Request, deps: ChatDeps): Promise<Response> {
  const now = deps.now ?? Date.now;
  const started = now();
  const log = deps.log ?? consoleSink;
  const sleep = deps.sleep ?? defaultSleep;
  const requestId = (deps.requestId ?? (() => crypto.randomUUID()))();
  const { config, limiter, provider } = deps;

  const entry: LogEntry = { requestId, model: "", provider: provider.name, status: 0, passages: 0, omitted: 0, historyTurns: 0, citations: 0, flags: 0, estimatedTokens: 0, durationMs: 0 };
  const finishLog = (patch: Partial<LogEntry>) => {
    const snap = limiter.snapshot();
    log(redactedLogLine({ ...entry, ...patch, remainingRequests: snap.headerRemaining.requests, remainingTokens: snap.headerRemaining.tokens, durationMs: now() - started }));
  };
  const fail = (status: number, code: AiErrorCode, message: string, extra: { retryAfter?: number; counter?: LimitCounter } = {}) => {
    finishLog({ status, error: code });
    return jsonError(status, code, message, extra);
  };

  if (config.mode === "off") return fail(503, "not_configured", MESSAGES.not_configured!);

  const denied = checkAccess(req.headers, config);
  if (denied) return fail(denied.status, denied.code, denied.message);

  const read = await readBody(req, config.maxBodyBytes);
  if (!read.ok) return fail(413, "too_large", "The request is too large.");
  let raw: unknown;
  try {
    raw = JSON.parse(read.text);
  } catch {
    return fail(400, "bad_request", "The request body is not valid JSON.");
  }
  const parsed = parseChatBody(raw, config.budget);
  if (!parsed.ok) return fail(parsed.status, parsed.code, parsed.message);
  const body = parsed.body;

  const manifest = buildManifest(body.passages);
  const prompt = buildPrompt(manifest, body.history, body.question, body.retrieval, body.task);
  const estimatedInput = estimateTokens(prompt.system) + estimateTokens(prompt.user);
  const model = body.task === "synthesis" ? config.synthesisModel : config.chatModel;
  Object.assign(entry, { model, passages: manifest.size, omitted: body.omitted ?? 0, historyTurns: body.task === "synthesis" ? 0 : body.history.length });
  if (estimatedInput > config.budget.maxInputTokens * 1.1) {
    return fail(413, "too_large", "Too much context for one request on Groq's free tier. Ask a narrower question.");
  }
  const reserve = estimatedInput + config.budget.maxCompletionTokens;
  entry.estimatedTokens = reserve;

  const admission = limiter.admit(reserve);
  if (!admission.ok) {
    const status = admission.code === "non_free_plan" ? 403 : 429;
    return fail(status, admission.code, admission.message, { retryAfter: admission.retryAfter, counter: admission.counter });
  }
  const reservation: Reservation = admission.reservation;

  // Abort the provider call when the browser disconnects or presses Stop.
  const abort = new AbortController();
  const onClientAbort = () => abort.abort();
  req.signal?.addEventListener("abort", onClientAbort, { once: true });

  const providerReq = { model, system: prompt.system, user: prompt.user, maxCompletionTokens: config.budget.maxCompletionTokens, reasoningEffort: config.reasoningEffort };
  let upstream: ProviderStream | undefined;
  for (let attempt = 0; !upstream; attempt++) {
    try {
      upstream = await provider.open(providerReq, abort.signal);
    } catch (e) {
      const err = e instanceof ProviderError ? e : new ProviderError("network", "Request failed.");
      limiter.observeHeaders(err.opts.headers);
      const retryAfter = err.opts.retryAfter;
      const canRetry =
        attempt === 0 &&
        !abort.signal.aborted &&
        ((err.kind === "rate_limited" && retryAfter !== undefined && retryAfter <= config.maxAutoRetrySeconds) || err.kind === "server");
      if (canRetry) {
        try {
          await sleep(err.kind === "rate_limited" ? retryAfter! * 1000 : 1000, abort.signal);
          continue;
        } catch {
          /* aborted while waiting */
        }
      }
      limiter.release(reservation);
      req.signal?.removeEventListener("abort", onClientAbort);
      if (err.kind === "rate_limited") {
        const wait = retryAfter ?? 60;
        const remainingRequests = err.opts.headers?.get("x-ratelimit-remaining-requests");
        const scope = remainingRequests === "0" ? "day" : "minute";
        limiter.blockFor(wait, scope);
        return fail(429, "rate_limited", MESSAGES.rate_limited!, { retryAfter: wait, counter: scope === "day" ? "requests_per_day" : "tokens_per_minute" });
      }
      if (err.kind === "aborted") return fail(499, "incomplete", "Stopped before the answer started.");
      const code: AiErrorCode = err.kind === "capacity" ? "capacity" : err.kind === "auth" ? "auth" : err.kind === "model_unavailable" ? "model_unavailable" : err.kind === "bad_request" ? "bad_request" : err.kind === "network" ? "network" : "server";
      return fail(code === "capacity" ? 503 : 502, code, MESSAGES[code] ?? "The AI request failed.");
    }
  }
  limiter.observeHeaders(upstream.headers);

  // The free-plan guard can trip on the very first response headers: stop before streaming anything.
  if (limiter.snapshot().nonFreePlan && config.guard.enabled) {
    abort.abort();
    limiter.release(reservation);
    req.signal?.removeEventListener("abort", onClientAbort);
    return fail(403, "non_free_plan", NON_FREE_PLAN_MESSAGE);
  }

  const tracker = createCitationTracker(manifest, body.task === "synthesis" ? { sections: true } : undefined);
  const events = upstream.events;
  const encoder = new TextEncoder();
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (e: AiEvent) => {
        if (!closed) controller.enqueue(encoder.encode(e.type === "start" ? encodeStart(e) : encodeEvent(e)));
      };
      let finish: FinishReason = "error";
      let usage: { input: number; output: number } | null = null;
      let errorCode: AiErrorCode | undefined;
      let citations = 0;
      let flags = 0;
      const count = (evs: AiEvent[]) => {
        for (const e of evs) {
          if (e.type === "citation") citations++;
          if (e.type === "flag") flags++;
          send(e);
        }
      };
      send({ type: "start", requestId, model, passages: manifest.size, omitted: body.omitted ?? 0, promptVersion: promptFor(body.task).version, ...(body.task === "synthesis" ? { task: "synthesis" as const } : {}) });
      for (const w of limiter.warnings()) send({ type: "warning", code: "near_limit", ...w });
      let finishSeen: "stop" | "length" | null = null;
      try {
        for await (const ev of events) {
          if (ev.type === "text") count(tracker.push(ev.text));
          else if (ev.type === "usage") usage = { input: ev.inputTokens, output: ev.outputTokens };
          else if (ev.type === "finish") finishSeen = ev.reason;
        }
        // Only a finished answer ("stop") gets a statement for its last sentence; a cut or length-limited one does not (plan 8.4).
        count(tracker.end({ complete: finishSeen === "stop" }));
        if (finishSeen) finish = finishSeen;
        else {
          finish = "error";
          errorCode = "incomplete";
          send({ type: "error", code: "incomplete", message: "The answer ended before it was finished." });
        }
      } catch (e) {
        const err = e instanceof ProviderError ? e : new ProviderError("server", "Stream failed.");
        count(tracker.end({ complete: false }));
        if (err.kind === "aborted" || abort.signal.aborted) finish = "aborted";
        else {
          finish = "error";
          errorCode = err.kind === "network" ? "network" : "incomplete";
          send({ type: "error", code: errorCode, message: "The answer stopped before it was finished. The text so far is kept." });
        }
      }
      // Settle: reported usage for a completed answer; otherwise keep the full reservation. An aborted stream always
      // keeps the full reservation (A10), even if usage arrived before the abort.
      const actual = usage && finish !== "aborted" ? usage.input + usage.output : null;
      limiter.settle(reservation, actual);
      const report: UsageReport = actual !== null && usage ? { inputTokens: usage.input, outputTokens: usage.output, estimated: false } : { inputTokens: estimatedInput, outputTokens: config.budget.maxCompletionTokens, estimated: true };
      send({ type: "done", finish, usage: report });
      finishLog({ status: 200, finish, error: errorCode, citations, flags, inputTokens: report.inputTokens, outputTokens: report.outputTokens, usageEstimated: report.estimated });
      req.signal?.removeEventListener("abort", onClientAbort);
      if (!closed) {
        closed = true;
        controller.close();
      }
    },
    cancel() {
      closed = true;
      abort.abort();
    },
  });

  return new Response(stream, { status: 200, headers: STREAM_HEADERS });
}
