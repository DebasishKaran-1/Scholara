import "server-only";
import Groq, { APIConnectionError, APIError, APIUserAbortError } from "groq-sdk";
import { type AiProvider, ProviderError, type ProviderErrorKind, type ProviderEvent, type ProviderStream } from "./provider";

/**
 * Groq Free tier through the official groq-sdk (approved decisions A1, A2, Revision 3).
 *
 * - SDK retries are off (maxRetries: 0): the route applies its own policy (one retry for a short 429 or a 5xx, never
 *   once streaming has begun).
 * - Only Chat Completions with streaming. No tools, no structured output, no Groq-native `documents`/citations (not
 *   used until their behaviour is verified live, A8). Model reasoning is not shown and is ignored if returned.
 * - Usage is read from the final chunk's `x_groq.usage` (groq-sdk ChatCompletionChunk.XGroq type); if it never
 *   arrives, the route keeps the full reservation.
 * - The API key is passed in by the caller from server configuration; it is never logged.
 */

/** The part of the SDK client this provider uses, so tests can inject a fake that never touches the network. */
export interface GroqLikeClient {
  chat: {
    completions: {
      create(
        params: Record<string, unknown>,
        options?: { signal?: AbortSignal },
      ): { withResponse(): Promise<{ data: AsyncIterable<unknown>; response: Response }> };
    };
  };
}

export function createGroqClient(apiKey: string): GroqLikeClient {
  return new Groq({ apiKey, maxRetries: 0, timeout: 60_000 }) as unknown as GroqLikeClient;
}

const retryAfterOf = (h: Headers | null | undefined): number | undefined => {
  const v = h?.get("retry-after");
  if (!v) return undefined;
  const n = Number(v);
  if (Number.isFinite(n) && n >= 0) return n;
  const date = Date.parse(v);
  return Number.isFinite(date) ? Math.max(0, Math.ceil((date - Date.now()) / 1000)) : undefined;
};

/** Maps SDK and HTTP errors to Scholara's provider error kinds. */
export function toProviderError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  if (err instanceof APIUserAbortError) return new ProviderError("aborted", "Stopped.");
  if (err instanceof APIConnectionError) return new ProviderError("network", "Could not reach Groq.");
  if (err instanceof APIError) {
    const status = err.status;
    const headers = (err.headers as Headers | undefined) ?? null;
    const body = JSON.stringify(err.error ?? "").toLowerCase();
    let kind: ProviderErrorKind;
    if (status === 429) kind = "rate_limited";
    else if (status === 498) kind = "capacity";
    else if (status === 401 || status === 403) kind = "auth";
    else if (status === 404 || ((status === 400 || status === 410) && /model.*(not found|decommission|does not exist|unavailable)|model_not_found|model_decommissioned/.test(body))) kind = "model_unavailable";
    else if (status !== undefined && status >= 500) kind = "server";
    else kind = "bad_request";
    return new ProviderError(kind, `Groq returned ${status ?? "an error"}.`, { status, retryAfter: retryAfterOf(headers), headers });
  }
  if (err instanceof Error && err.name === "AbortError") return new ProviderError("aborted", "Stopped.");
  return new ProviderError("network", "Groq request failed.");
}

interface ChunkLike {
  choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[];
  x_groq?: { usage?: { prompt_tokens?: number; completion_tokens?: number } | null; error?: string | null } | null;
}

export function createGroqProvider(client: GroqLikeClient): AiProvider {
  return {
    name: "groq",
    async open(req, signal): Promise<ProviderStream> {
      let data: AsyncIterable<unknown>;
      let response: Response;
      try {
        ({ data, response } = await client.chat.completions
          .create(
            {
              model: req.model,
              messages: [
                { role: "system", content: req.system },
                { role: "user", content: req.user },
              ],
              stream: true,
              max_completion_tokens: req.maxCompletionTokens,
              reasoning_effort: req.reasoningEffort,
            },
            { signal },
          )
          .withResponse());
      } catch (err) {
        throw toProviderError(err);
      }
      async function* events(): AsyncGenerator<ProviderEvent> {
        try {
          for await (const raw of data) {
            const chunk = raw as ChunkLike;
            if (chunk.x_groq?.error) throw new ProviderError("server", "The Groq stream stopped early.");
            const choice = chunk.choices?.[0];
            const text = choice?.delta?.content;
            if (text) yield { type: "text", text };
            const u = chunk.x_groq?.usage;
            if (u && typeof u.prompt_tokens === "number" && typeof u.completion_tokens === "number") {
              yield { type: "usage", inputTokens: u.prompt_tokens, outputTokens: u.completion_tokens };
            }
            if (choice?.finish_reason === "stop" || choice?.finish_reason === "length") yield { type: "finish", reason: choice.finish_reason };
          }
        } catch (err) {
          throw toProviderError(err);
        }
      }
      return { headers: response.headers, events: events() };
    },
  };
}
