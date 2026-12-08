import "server-only";
import type { AiErrorCode, FinishReason } from "../types";

/**
 * One log line per AI request (approved decision A9). Built only from an explicit list of fields: counts, codes and
 * timings. Never content, titles, author names, record ids, keys or tokens. A unit test checks this.
 */

export interface LogEntry {
  requestId: string;
  model: string;
  provider: "groq" | "mock" | "off";
  status: number;
  finish?: FinishReason;
  error?: AiErrorCode;
  passages: number;
  omitted: number;
  historyTurns: number;
  citations: number;
  flags: number;
  estimatedTokens: number;
  inputTokens?: number;
  outputTokens?: number;
  usageEstimated?: boolean;
  remainingRequests?: number;
  remainingTokens?: number;
  durationMs: number;
}

const FIELDS: readonly (keyof LogEntry)[] = [
  "requestId",
  "model",
  "provider",
  "status",
  "finish",
  "error",
  "passages",
  "omitted",
  "historyTurns",
  "citations",
  "flags",
  "estimatedTokens",
  "inputTokens",
  "outputTokens",
  "usageEstimated",
  "remainingRequests",
  "remainingTokens",
  "durationMs",
];

/** Copies only the allowed fields, with only primitive values. Anything else passed in is dropped. */
export function redactedLogLine(entry: LogEntry): string {
  const out: Record<string, string | number | boolean> = { event: "scholara.ai.chat" };
  for (const k of FIELDS) {
    const v = (entry as unknown as Record<string, unknown>)[k];
    if (typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (typeof v === "string") out[k] = k === "requestId" || k === "model" ? v.slice(0, 80) : v.slice(0, 40);
  }
  return JSON.stringify(out);
}

export type LogSink = (line: string) => void;
export const consoleSink: LogSink = (line) => console.info(line);
