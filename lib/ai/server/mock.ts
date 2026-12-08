import "server-only";
import { estimateTokens } from "../budget";
import { type AiProvider, ProviderError, type ProviderEvent, type ProviderRequest, type ProviderStream } from "./provider";

/**
 * Deterministic stand-in for Groq (approved decision A1). Used by every automated test and by `AI_PROVIDER=mock` for
 * local development. Never touches the network and needs no key. The answer cites the first passages it finds in the
 * prompt, so citations flow through the real validation path.
 *
 * Scenarios (selected per request in mock mode only, through the x-scholara-mock-scenario header):
 *   default        a short answer with valid citations
 *   slow           the same answer, one word at a time with a delay (streaming tests)
 *   cutoff         stops mid-answer without finishing (an incomplete stream)
 *   length         ends with finish reason "length" (answer cut short at max_completion_tokens)
 *   bad_markers    cites a passage that does not exist and writes a free-text reference
 *   no_usage       finishes without reporting usage
 *   rate_limited   refused with 429 and retry-after: 30
 *   rate_limited_short  refused with 429 and retry-after: 1 (the route retries once)
 *   capacity       refused with 498 (capacity)
 *   server_error   refused with 500
 *   stream_error   fails after the first words
 *   non_free_plan  answers, but reports rate-limit headers above the free plan
 */

export type MockScenario =
  | "default"
  | "slow"
  | "cutoff"
  | "length"
  | "bad_markers"
  | "no_usage"
  | "rate_limited"
  | "rate_limited_short"
  | "capacity"
  | "server_error"
  | "stream_error"
  | "non_free_plan";

export const MOCK_SCENARIOS: readonly MockScenario[] = [
  "default",
  "slow",
  "cutoff",
  "length",
  "bad_markers",
  "no_usage",
  "rate_limited",
  "rate_limited_short",
  "capacity",
  "server_error",
  "stream_error",
  "non_free_plan",
];

export const isMockScenario = (v: unknown): v is MockScenario => typeof v === "string" && (MOCK_SCENARIOS as readonly string[]).includes(v);

export interface MockOptions {
  scenario?: MockScenario;
  /** Delay between pieces in the "slow" scenario. */
  delayMs?: number;
  /** Rate-limit headers to report (defaults look like the published free plan). */
  headers?: Record<string, string>;
  /**
   * Report x-ratelimit-* headers on success (default true). The dev server's mock turns this off so that local limits
   * set with AI_LIMIT_* are not tightened to the free-plan values (header-based limits, A9); the non_free_plan scenario
   * always reports them.
   */
  rateLimitHeaders?: boolean;
  /** Called with every request, for tests. */
  onRequest?: (req: ProviderRequest) => void;
}

const FREE_HEADERS = {
  "x-ratelimit-limit-requests": "1000",
  "x-ratelimit-remaining-requests": "999",
  "x-ratelimit-reset-requests": "1m26.4s",
  "x-ratelimit-limit-tokens": "8000",
  "x-ratelimit-remaining-tokens": "7000",
  "x-ratelimit-reset-tokens": "7.5s",
};

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new ProviderError("aborted", "Stopped."));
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

/** The answer the mock gives: cites up to two passages found in the prompt. */
export function mockAnswer(user: string, scenario: MockScenario): string {
  const markers = [...new Set([...user.matchAll(/^\[(P\d+)\]/gm)].map((m) => m[1]))].slice(0, 2);
  if (scenario === "bad_markers") return "This claim cites a passage that was never sent [P999], and invents a reference (Smith, 2020).";
  if (markers.length === 0) return "The passages provided do not contain enough information to answer this question.";
  const [a, b] = markers;
  return b
    ? `Mock answer: the first passage supports the first point [${a}]. The second passage adds a related point [${b}][${a}].`
    : `Mock answer: the only passage provided supports this point [${a}].`;
}

export function createMockProvider(opts: MockOptions = {}): AiProvider {
  return {
    name: "mock",
    async open(req, signal): Promise<ProviderStream> {
      opts.onRequest?.(req);
      const scenario = opts.scenario ?? "default";
      const base = scenario === "non_free_plan" ? { ...FREE_HEADERS, "x-ratelimit-limit-tokens": "250000", "x-ratelimit-limit-requests": "500000" } : opts.rateLimitHeaders === false ? {} : FREE_HEADERS;
      const headers = new Headers({ ...base, ...opts.headers });
      if (signal.aborted) throw new ProviderError("aborted", "Stopped.");
      if (scenario === "rate_limited" || scenario === "rate_limited_short") {
        const retryAfter = scenario === "rate_limited" ? 30 : 1;
        throw new ProviderError("rate_limited", "Rate limit reached.", { status: 429, retryAfter, headers: new Headers({ ...(opts.rateLimitHeaders === false ? {} : { ...FREE_HEADERS, "x-ratelimit-remaining-tokens": "0" }), "retry-after": String(retryAfter) }) });
      }
      if (scenario === "capacity") throw new ProviderError("capacity", "Capacity reached.", { status: 498, headers });
      if (scenario === "server_error") throw new ProviderError("server", "Server error.", { status: 500, headers });

      const answer = mockAnswer(req.user, scenario);
      const pieces = scenario === "slow" ? answer.split(/(?<= )/) : answer.match(/[\s\S]{1,17}/g) ?? [];
      const delay = opts.delayMs ?? (scenario === "slow" ? 60 : 0);
      async function* events(): AsyncGenerator<ProviderEvent> {
        let sent = "";
        for (let i = 0; i < pieces.length; i++) {
          if (scenario === "cutoff" && i >= Math.floor(pieces.length / 2)) return;
          if (scenario === "stream_error" && i === 2) throw new ProviderError("server", "The stream failed.");
          if (delay) await sleep(delay, signal);
          else if (signal.aborted) throw new ProviderError("aborted", "Stopped.");
          sent += pieces[i];
          yield { type: "text", text: pieces[i] };
        }
        if (scenario !== "no_usage") yield { type: "usage", inputTokens: estimateTokens(req.system + req.user), outputTokens: estimateTokens(sent) };
        yield { type: "finish", reason: scenario === "length" ? "length" : "stop" };
      }
      return { headers, events: events() };
    },
  };
}
