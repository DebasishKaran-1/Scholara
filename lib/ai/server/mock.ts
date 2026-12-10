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
 *
 * Grounding scenarios (M4-C, docs/M4-C-plan.md 12.2). They build their wording from the passages actually in the prompt, so
 * quotations and figures are real (or deliberately altered) and flow through the real checks:
 *   grounded       one marker per sentence, a verbatim quotation and a figure from the first passage
 *   grouped        one marker after three sentences
 *   interpretation sentences ending in [AI], with and without a passage, and an [AI]-only sentence with a bare number
 *   untagged       an uncited transition and an uncited sentence with a number
 *   bad_quote      a quotation with one altered word next to a valid marker
 *   quote_in_other a real quotation of the second passage cited to the first
 *   quote_in_note  a real quotation of the user's own note, cited to that note
 *   bad_figure     a number that is in no sent passage
 *   partial        answers part and says the rest is not covered
 *   insufficient   says the passages do not establish an answer
 *   contradiction  two positions, each with its own marker
 *   long_multi     ten cited sentences across up to five passages
 *   late_free_text a model-written reference in the middle of the answer
 *   cutoff_in_quote the stream ends inside an open quotation
 *   missing_marker "A [P1]. B. C [P2]." (the ambiguous boundary of plan 5.1.1)
 *   closers        sentences ending in closing quotation marks, ) and ] followed by markers (plan 5.1.2)
 *   segmentation_negatives decimals, abbreviations, initials, an ellipsis and quoted punctuation inside cited sentences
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
  | "non_free_plan"
  | "grounded"
  | "grouped"
  | "interpretation"
  | "untagged"
  | "bad_quote"
  | "quote_in_other"
  | "quote_in_note"
  | "bad_figure"
  | "partial"
  | "insufficient"
  | "contradiction"
  | "long_multi"
  | "late_free_text"
  | "cutoff_in_quote"
  | "missing_marker"
  | "closers"
  | "segmentation_negatives";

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
  "grounded",
  "grouped",
  "interpretation",
  "untagged",
  "bad_quote",
  "quote_in_other",
  "quote_in_note",
  "bad_figure",
  "partial",
  "insufficient",
  "contradiction",
  "long_multi",
  "late_free_text",
  "cutoff_in_quote",
  "missing_marker",
  "closers",
  "segmentation_negatives",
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

interface PromptPassage {
  marker: string;
  heading: string;
  text: string;
}

/** The passages of the prompt, as the model sees them: "[P1] (class) label" then the text. */
function promptPassages(user: string): PromptPassage[] {
  const block = user.split(/\n\n---\n\n/)[0] ?? "";
  return [...block.matchAll(/^\[(P\d+)\] \(([^)]*)\) [^\n]*\n([^\n]*)/gm)].map((m) => ({ marker: m[1], heading: m[2], text: m[3] }));
}

const firstWords = (t: string, n: number) => t.replace(/\s+/g, " ").trim().split(" ").slice(0, n).join(" ");
const firstNumber = (t: string) => /\d[\d,]*(?:\.\d+)?%?/.exec(t)?.[0];

/** The answer the mock gives: cites up to two passages found in the prompt. */
export function mockAnswer(user: string, scenario: MockScenario): string {
  const ps = promptPassages(user);
  const markers = [...new Set([...user.matchAll(/^\[(P\d+)\]/gm)].map((m) => m[1]))].slice(0, 2);
  const [p1, p2] = ps;
  const m1 = p1?.marker ?? "P1";
  const m2 = p2?.marker ?? m1;
  switch (scenario) {
    case "bad_markers":
      return "This claim cites a passage that was never sent [P999], and invents a reference (Smith, 2020).";
    case "grounded": {
      if (!p1) break;
      const n = firstNumber(p1.text);
      return `The first passage says "${firstWords(p1.text, 6)}" [${m1}]. ${n ? `It also reports ${n} [${m1}]. ` : ""}The second passage adds a related point [${m2}].`;
    }
    case "grouped":
      return `The first passage makes one point. It also makes a second point. Together they matter [${m1}].`;
    case "interpretation":
      return `The first passage supports one point [${m1}]. This suggests a wider pattern [AI]. The effect may reach 20% in practice [AI]. Taken with the first passage it looks consistent [${m1}][AI].`;
    case "untagged":
      return `The first passage supports one point [${m1}]. That is a useful framing. Roughly 34% of cases were affected.`;
    case "bad_quote": {
      if (!p1) break;
      const w = firstWords(p1.text, 6).split(" ");
      w[2] = "banana";
      return `The first passage says "${w.join(" ")}" [${m1}].`;
    }
    case "quote_in_other":
      return `The second passage says "${firstWords(p2?.text ?? p1?.text ?? "", 6)}" [${m1}].`;
    case "quote_in_note": {
      const note = ps.find((p) => p.heading === "your note") ?? p1;
      return `A source says "${firstWords(note?.text ?? "", 6)}" [${note?.marker ?? m1}].`;
    }
    case "bad_figure":
      return `The first passage reports 987654 cases [${m1}].`;
    case "partial":
      return `The first passage answers part of the question [${m1}]. The rest is not covered by the passages sent.`;
    case "insufficient":
      return "The passages sent do not contain enough information to answer this question.";
    case "contradiction":
      return `One passage reports a benefit [${m1}]. Another passage reports no benefit [${m2}].`;
    case "long_multi": {
      const ms = ps.slice(0, 5).map((p) => p.marker);
      const use = ms.length ? ms : [m1];
      return Array.from({ length: 10 }, (_, i) => `Point ${i + 1} is stated in the research [${use[i % use.length]}].`).join(" ");
    }
    case "late_free_text":
      return `The first passage supports this point [${m1}]. A later claim cites (Smith, 2020) in the middle of the answer. The answer ends with one more cited sentence [${m2}].`;
    case "cutoff_in_quote":
      return `The first passage supports one point [${m1}]. It says "the treatment was effective in`;
    case "missing_marker":
      return `The cohort had 120 participants [${m1}]. Dropout was high. The mean age was 41 [${m2}].`;
    case "closers":
      return `He said "It worked well in most trials." [${m1}] The result was significant.) [${m2}] The evidence holds.] [${m1}] The effect was reported (see "Table 2.") [${m2}] It held up (“in practice.”) [${m1}]`;
    case "segmentation_negatives":
      return `The mean age was 41.5 years [${m1}]. Smith et al. found a rise [${m1}]. J. R. R. Tolkien wrote it [${m2}]. He paused... and went on [${m1}]. She wrote "It worked. It was fast," and left [${m2}].`;
    default:
      break;
  }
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
          if (scenario === "cutoff_in_quote" && i >= pieces.length) return;
          if (scenario === "stream_error" && i === 2) throw new ProviderError("server", "The stream failed.");
          if (delay) await sleep(delay, signal);
          else if (signal.aborted) throw new ProviderError("aborted", "Stopped.");
          sent += pieces[i];
          yield { type: "text", text: pieces[i] };
        }
        if (scenario === "cutoff_in_quote") return; // the stream ends inside an open quotation, with no finish
        if (scenario !== "no_usage") yield { type: "usage", inputTokens: estimateTokens(req.system + req.user), outputTokens: estimateTokens(sent) };
        yield { type: "finish", reason: scenario === "length" ? "length" : "stop" };
      }
      return { headers, events: events() };
    },
  };
}
