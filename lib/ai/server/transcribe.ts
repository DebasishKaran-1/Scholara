import "server-only";
import { toFile } from "groq-sdk";
import type { AiErrorBody, AiErrorCode } from "../types";
import { checkAccess } from "./access";
import type { AiServerConfig } from "./config";
import { consoleSink, type LogSink } from "./log";
import { ProviderError } from "./provider";
import type { TranscribeLimiter, TranscribeReservation } from "./transcribe-limiter";
import type { TranscribeProvider } from "./transcribe-provider";

/**
 * POST /api/ai/transcribe, independent of Next.js so it can be tested with plain Request objects (the sibling of
 * lib/ai/server/chat.ts, for voice-to-text).
 *
 * Order of work: configured? → access checks → content-type → bounded raw-byte read (never req.formData() directly,
 * which has no size cap) → multipart parse → validate the audio field (present, non-empty, within the byte cap, an
 * allowed format) → free-tier limiter → call Groq Whisper → empty-transcript check → JSON { text }.
 *
 * Privacy: the audio bytes live only in memory for this request and are forwarded to Groq and nowhere else; nothing
 * here writes them to a database, a file, or a log. The log line below lists counts and codes only, never audio
 * content or the transcript text itself.
 */

export interface TranscribeDeps {
  config: AiServerConfig;
  limiter: TranscribeLimiter;
  provider: TranscribeProvider;
  log?: LogSink;
  now?: () => number;
  requestId?: () => string;
}

/** Formats Groq's Whisper endpoint accepts, and the file extension Scholara asks Groq to treat each one as. */
const EXT_FOR: Readonly<Record<string, string>> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "mp4",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/wave": "wav",
  "audio/x-wav": "wav",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
  "audio/x-m4a": "m4a",
  "audio/m4a": "m4a",
};

const MESSAGES: Partial<Record<AiErrorCode, string>> = {
  not_configured: "Voice input is not set up. Add GROQ_API_KEY to the server's .env.local and restart Scholara.",
  rate_limited: "Groq's free-tier limit for voice transcription was reached.",
  busy: "Another recording is still being transcribed.",
  local_limit: "Groq's free-tier limit for voice transcription was reached.",
  capacity: "Groq is busy right now. Try again later.",
  auth: "Groq rejected the API key. Check GROQ_API_KEY on the server.",
  model_unavailable: "The configured Whisper model is not available. Check AI_TRANSCRIBE_MODEL.",
  server: "Groq had a problem transcribing that recording. Try again.",
  network: "Could not reach Groq. Check the connection and try again.",
  bad_request: "That recording could not be processed.",
  empty_audio: "No speech was detected in that recording.",
  too_large: "The recording is too large.",
  incomplete: "Stopped before the transcript was ready.",
};

function jsonError(status: number, code: AiErrorCode, message: string, retryAfter?: number): Response {
  const body: AiErrorBody = { error: { code, message, ...(retryAfter !== undefined ? { retryAfter } : {}) } };
  const headers: Record<string, string> = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  if (retryAfter !== undefined) headers["Retry-After"] = String(Math.max(1, Math.ceil(retryAfter)));
  return new Response(JSON.stringify(body), { status, headers });
}

/** Reads the request body as raw bytes, capped at `max`, without decoding it as text (the body is binary multipart). */
async function readBoundedBytes(req: Request, max: number): Promise<{ ok: true; bytes: Uint8Array } | { ok: false }> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return { ok: false };
  if (!req.body) return { ok: true, bytes: new Uint8Array(0) };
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
  return { ok: true, bytes: all };
}

/** Multipart framing overhead (boundary lines, field headers, the optional duration/mimeType fields): generous but bounded. */
const FORM_OVERHEAD_BYTES = 64 * 1024;

export async function handleTranscribe(req: Request, deps: TranscribeDeps): Promise<Response> {
  const now = deps.now ?? Date.now;
  const started = now();
  const log = deps.log ?? consoleSink;
  const requestId = (deps.requestId ?? (() => crypto.randomUUID()))();
  const { config, limiter, provider } = deps;

  const finishLog = (patch: Record<string, string | number | boolean | undefined>) => {
    const line: Record<string, string | number | boolean> = { event: "scholara.ai.transcribe", requestId, provider: provider.name, durationMs: now() - started };
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) line[k] = v;
    log(JSON.stringify(line));
  };
  const fail = (status: number, code: AiErrorCode, message: string, retryAfter?: number) => {
    finishLog({ status, error: code });
    return jsonError(status, code, message, retryAfter);
  };

  if (config.mode === "off") return fail(503, "not_configured", MESSAGES.not_configured!);

  const denied = checkAccess(req.headers, config, { requireJson: false });
  if (denied) return fail(denied.status, denied.code, denied.message);

  const type = req.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\b/i.test(type)) return fail(415, "bad_request", "Requests must be multipart/form-data.");

  const read = await readBoundedBytes(req, config.maxAudioBytes + FORM_OVERHEAD_BYTES);
  if (!read.ok) return fail(413, "too_large", MESSAGES.too_large!);

  let form: FormData;
  try {
    form = await new Response(new Blob([Buffer.from(read.bytes)]), { headers: { "content-type": type } }).formData();
  } catch {
    return fail(400, "bad_request", "The request could not be read.");
  }

  const file = form.get("audio");
  if (!(file instanceof Blob) || file.size === 0) return fail(400, "bad_request", "No recording was provided.");
  if (file.size > config.maxAudioBytes) return fail(413, "too_large", MESSAGES.too_large!);

  const declaredMime = form.get("mimeType");
  const mimeType = (typeof declaredMime === "string" && declaredMime ? declaredMime : file.type || "").toLowerCase().split(";")[0].trim();
  const ext = EXT_FOR[mimeType];
  if (!ext) return fail(400, "bad_request", "That audio format is not supported.");

  const durationRaw = form.get("durationMs");
  const durationMs = typeof durationRaw === "string" && /^\d+$/.test(durationRaw) ? Number(durationRaw) : undefined;
  const maxMs = config.maxAudioDurationSeconds * 1000;
  if (durationMs !== undefined && durationMs > maxMs * 1.5) return fail(413, "too_large", "The recording is too long.");
  // Audio-seconds for the limiter: the browser's own timer when it sent one, else a conservative estimate from the byte size.
  const estimatedSeconds = durationMs !== undefined ? Math.min(durationMs, maxMs * 1.5) / 1000 : Math.min(config.maxAudioDurationSeconds * 1.5, file.size / 4000);

  const admission = limiter.admit(estimatedSeconds);
  if (!admission.ok) return fail(429, admission.code === "busy" ? "busy" : "local_limit", admission.message, admission.retryAfter);
  const reservation: TranscribeReservation = admission.reservation;

  const abort = new AbortController();
  const onClientAbort = () => abort.abort();
  req.signal?.addEventListener("abort", onClientAbort, { once: true });
  const cleanup = () => req.signal?.removeEventListener("abort", onClientAbort);

  let result;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const uploadable = await toFile(bytes, `recording.${ext}`, { type: mimeType });
    result = await provider.transcribe({ model: config.transcribeModel, file: uploadable }, abort.signal);
  } catch (e) {
    limiter.release(reservation);
    cleanup();
    const err = e instanceof ProviderError ? e : new ProviderError("network", "Request failed.");
    if (err.kind === "aborted") return fail(499, "incomplete", MESSAGES.incomplete!);
    if (err.kind === "rate_limited") {
      const wait = err.opts.retryAfter ?? 30;
      limiter.blockFor(wait);
      return fail(429, "rate_limited", MESSAGES.rate_limited!, wait);
    }
    const code: AiErrorCode =
      err.kind === "capacity" ? "capacity" : err.kind === "auth" ? "auth" : err.kind === "model_unavailable" ? "model_unavailable" : err.kind === "bad_request" ? "bad_request" : err.kind === "network" ? "network" : "server";
    return fail(code === "capacity" ? 503 : 502, code, MESSAGES[code] ?? "The transcription request failed.");
  }
  limiter.release(reservation);
  cleanup();

  const text = result.text.trim();
  if (!text) return fail(422, "empty_audio", MESSAGES.empty_audio!);

  finishLog({ status: 200, textLength: text.length, audioBytes: file.size, estimatedSeconds: Math.round(estimatedSeconds) });
  return new Response(JSON.stringify({ text }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
