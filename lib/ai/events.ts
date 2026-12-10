import type { AiEvent } from "./types";

/**
 * Newline-delimited JSON for the AI stream. One event per line. Pure; used by the route (encode) and the browser (decode).
 *
 * The first event is padded past 1 KB because Safari/WebKit holds back a streamed response until 1024 bytes have arrived
 * (Next.js streaming guide). Without it, "Thinking…" would not show until the answer was well under way.
 */

export const START_PAD_BYTES = 1100;

export function encodeEvent(event: AiEvent): string {
  return JSON.stringify(event) + "\n";
}

/** The start event with padding so that its line is at least START_PAD_BYTES long. */
export function encodeStart(event: Extract<AiEvent, { type: "start" }>): string {
  const bare = JSON.stringify({ ...event, pad: "" });
  const need = Math.max(0, START_PAD_BYTES - bare.length);
  return JSON.stringify({ ...event, pad: " ".repeat(need) }) + "\n";
}

const KNOWN = new Set(["start", "text", "citation", "statement", "section", "flag", "warning", "done", "error"]);

/** Parses one line. Returns null for blank or malformed lines and unknown event types, so a bad line is skipped, not fatal. */
export function parseEventLine(line: string): AiEvent | null {
  const t = line.trim();
  if (!t) return null;
  try {
    const v = JSON.parse(t) as unknown;
    if (!v || typeof v !== "object" || !KNOWN.has((v as { type?: unknown }).type as string)) return null;
    return v as AiEvent;
  } catch {
    return null;
  }
}

/** Incremental decoder: feed text chunks as they arrive, get the complete events so far. Lines split across chunks are joined. */
export class EventDecoder {
  private buf = "";
  push(chunk: string): AiEvent[] {
    this.buf += chunk;
    const out: AiEvent[] = [];
    let nl: number;
    while ((nl = this.buf.indexOf("\n")) >= 0) {
      const ev = parseEventLine(this.buf.slice(0, nl));
      this.buf = this.buf.slice(nl + 1);
      if (ev) out.push(ev);
    }
    return out;
  }
  /** Whatever is left after the stream ended (a last line without a newline). */
  end(): AiEvent[] {
    const ev = parseEventLine(this.buf);
    this.buf = "";
    return ev ? [ev] : [];
  }
}

/** Reads every event from a streamed fetch Response body. */
export async function* readEvents(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<AiEvent> {
  const reader = body.getReader();
  const text = new TextDecoder();
  const dec = new EventDecoder();
  try {
    while (true) {
      if (signal?.aborted) return;
      const { value, done } = await reader.read();
      if (done) break;
      yield* dec.push(text.decode(value, { stream: true }));
    }
    yield* dec.push(text.decode());
    yield* dec.end();
  } finally {
    reader.releaseLock();
  }
}
