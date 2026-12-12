import "server-only";
import Groq from "groq-sdk";
import type { Uploadable } from "groq-sdk";
import { toProviderError } from "./groq";
import { ProviderError } from "./provider";

/**
 * Groq Whisper (whisper-large-v3-turbo) through the official groq-sdk, the audio sibling of lib/ai/server/groq.ts.
 *
 * - No `language` parameter is sent: omitting it lets Whisper auto-detect the spoken language (English, Indian English
 *   accents, Hindi, or any other language Whisper supports), rather than forcing English.
 * - response_format "json" (the SDK's default/typed shape): only the transcript text is needed.
 * - SDK retries are off (maxRetries: 0); the route does not retry a transcription automatically (unlike chat, A9).
 */

export interface TranscribeRequest {
  model: string;
  file: Uploadable;
}

export interface TranscribeResult {
  text: string;
  headers: Headers | null;
}

export interface TranscribeProvider {
  readonly name: "groq" | "mock" | "off";
  transcribe(req: TranscribeRequest, signal: AbortSignal): Promise<TranscribeResult>;
}

/** The part of the SDK client this provider uses, so tests can inject a fake that never touches the network. */
export interface GroqAudioLikeClient {
  audio: {
    transcriptions: {
      create(
        params: Record<string, unknown>,
        options?: { signal?: AbortSignal },
      ): { withResponse(): Promise<{ data: { text?: string | null }; response: Response }> };
    };
  };
}

export function createGroqAudioClient(apiKey: string): GroqAudioLikeClient {
  return new Groq({ apiKey, maxRetries: 0, timeout: 60_000 }) as unknown as GroqAudioLikeClient;
}

export function createGroqTranscribeProvider(client: GroqAudioLikeClient): TranscribeProvider {
  return {
    name: "groq",
    async transcribe(req, signal): Promise<TranscribeResult> {
      try {
        const { data, response } = await client.audio.transcriptions
          .create({ model: req.model, file: req.file, response_format: "json" }, { signal })
          .withResponse();
        return { text: data.text ?? "", headers: response.headers };
      } catch (err) {
        throw toProviderError(err);
      }
    },
  };
}

export type TranscribeMockScenario = "default" | "empty" | "rate_limited" | "server_error" | "auth_error" | "capacity";

export const TRANSCRIBE_MOCK_SCENARIOS: readonly TranscribeMockScenario[] = ["default", "empty", "rate_limited", "server_error", "auth_error", "capacity"];

export const isTranscribeMockScenario = (v: unknown): v is TranscribeMockScenario => typeof v === "string" && (TRANSCRIBE_MOCK_SCENARIOS as readonly string[]).includes(v);

/** Deterministic stand-in for Groq's Whisper endpoint. Used by AI_PROVIDER=mock and every automated test. */
export function createMockTranscribeProvider(opts: { scenario?: TranscribeMockScenario; onRequest?: (req: TranscribeRequest) => void } = {}): TranscribeProvider {
  return {
    name: "mock",
    async transcribe(req, signal): Promise<TranscribeResult> {
      opts.onRequest?.(req);
      if (signal.aborted) throw new ProviderError("aborted", "Stopped.");
      const scenario = opts.scenario ?? "default";
      if (scenario === "rate_limited") throw new ProviderError("rate_limited", "Rate limit reached.", { status: 429, retryAfter: 5 });
      if (scenario === "server_error") throw new ProviderError("server", "Server error.", { status: 500 });
      if (scenario === "auth_error") throw new ProviderError("auth", "Invalid API key.", { status: 401 });
      if (scenario === "capacity") throw new ProviderError("capacity", "Capacity reached.", { status: 498 });
      if (scenario === "empty") return { text: "", headers: null };
      return { text: "This is a mock transcription of the recorded audio.", headers: null };
    },
  };
}
