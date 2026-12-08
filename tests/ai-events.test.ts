import { describe, expect, it } from "vitest";
import { encodeEvent, encodeStart, EventDecoder, parseEventLine, readEvents, START_PAD_BYTES } from "../lib/ai/events";
import type { AiEvent } from "../lib/ai/types";

const events: AiEvent[] = [
  { type: "text", text: "Hello “world” — \n with newline" },
  { type: "citation", marker: "P2", at: 5, kind: "pdf", ref: { fileId: "pdf-1", page: 3, sourceId: "S1" }, label: "A (2020), p. 3" },
  { type: "flag", reason: "unknown_marker", raw: "[P9]", at: 7 },
  { type: "warning", code: "near_limit", counter: "tokens_per_day", used: 170000, limit: 200000 },
  { type: "done", finish: "stop", usage: { inputTokens: 10, outputTokens: 20, estimated: false } },
  { type: "error", code: "rate_limited", message: "wait", retryAfter: 12 },
];

describe("AI event encoding", () => {
  it("round-trips every event type, one line each", () => {
    for (const e of events) {
      const line = encodeEvent(e);
      expect(line.endsWith("\n")).toBe(true);
      expect(line.slice(0, -1)).not.toContain("\n");
      expect(parseEventLine(line)).toEqual(e);
    }
  });

  it("pads the start event past WebKit's 1024-byte buffer", () => {
    const line = encodeStart({ type: "start", requestId: "r1", model: "m", passages: 2, omitted: 0 });
    expect(new TextEncoder().encode(line).length).toBeGreaterThanOrEqual(START_PAD_BYTES);
    expect(START_PAD_BYTES).toBeGreaterThan(1024);
    const ev = parseEventLine(line);
    expect(ev).toMatchObject({ type: "start", requestId: "r1", passages: 2 });
  });

  it("skips blank, malformed and unknown lines instead of failing", () => {
    expect(parseEventLine("")).toBeNull();
    expect(parseEventLine("{not json")).toBeNull();
    expect(parseEventLine('{"type":"mystery"}')).toBeNull();
    expect(parseEventLine("42")).toBeNull();
  });

  it("joins lines split across chunks at any point", () => {
    const wire = events.map(encodeEvent).join("");
    for (let cut = 1; cut < wire.length; cut += 7) {
      const d = new EventDecoder();
      const got = [...d.push(wire.slice(0, cut)), ...d.push(wire.slice(cut)), ...d.end()];
      expect(got).toEqual(events);
    }
  });

  it("returns a final line that has no trailing newline", () => {
    const d = new EventDecoder();
    expect(d.push('{"type":"text","text":"a"}')).toEqual([]);
    expect(d.end()).toEqual([{ type: "text", text: "a" }]);
  });

  it("reads a streamed body, including multi-byte characters split between chunks", async () => {
    const bytes = new TextEncoder().encode(events.map(encodeEvent).join(""));
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += 5) c.enqueue(bytes.slice(i, i + 5));
        c.close();
      },
    });
    const got: AiEvent[] = [];
    for await (const e of readEvents(body)) got.push(e);
    expect(got).toEqual(events);
  });
});
