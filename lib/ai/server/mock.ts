import "server-only";
import { estimateTokens } from "../budget";
import { SYNTHESIS_SYSTEM_PROMPT } from "../prompt";
import { SECTION_HEADINGS } from "../synthesis/sections";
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
 *
 * Synthesis scenarios (M4-D plan 10.4). A request whose system prompt is the synthesis prompt gets a sectioned answer, with no
 * scenario header too ("synth_basic"). Every scenario is built from the real [Pn] headings and labels in the prompt:
 *   synth_basic                  one sentence per section, citing two sources in Common findings
 *   synth_conflict               two positions under Differences and conflicts, each with its own marker
 *   synth_common_one_source      a Common findings sentence whose markers all come from ONE source
 *   synth_single_many_sources    a "Reported by one source only" sentence citing two sources
 *   synth_interp_untagged        a sentence under Interpretation (AI) with no [AI]
 *   synth_interp_in_findings     an [AI] sentence under Common findings
 *   synth_unknown_heading        a section heading outside the five (becomes "other")
 *   synth_no_headings            a plain answer with no headings
 *   synth_cutoff_mid_heading     the stream ends in the middle of a heading line (no finish)
 *   synth_uncovered_source       cites only the first source
 *   synth_long_all_sections      all five sections, several sentences each, plus an unknown heading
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
  | "segmentation_negatives"
  | "synth_basic"
  | "synth_conflict"
  | "synth_common_one_source"
  | "synth_single_many_sources"
  | "synth_interp_untagged"
  | "synth_interp_in_findings"
  | "synth_unknown_heading"
  | "synth_no_headings"
  | "synth_cutoff_mid_heading"
  | "synth_uncovered_source"
  | "synth_long_all_sections";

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
  "synth_basic",
  "synth_conflict",
  "synth_common_one_source",
  "synth_single_many_sources",
  "synth_interp_untagged",
  "synth_interp_in_findings",
  "synth_unknown_heading",
  "synth_no_headings",
  "synth_cutoff_mid_heading",
  "synth_uncovered_source",
  "synth_long_all_sections",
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

/** The source a passage belongs to, from its label ("Lovelace (2020), PDF page 4" → "Lovelace (2020)"). */
function sourceOf(label: string): string {
  return label.replace(/^Your note on /, "").replace(/,\s*(?:PDF page|pp?\.)\s.*$/, "").trim();
}

/** The sentence-ending text of a passage, short enough to read. */
const gist = (t: string) => firstWords(t, 8).replace(/["\[\]#]/g, "");

/**
 * A sectioned answer built from the passages in the prompt (plan 10.4). Passages are grouped by the source named in their
 * heading line, so the cited markers really do come from one source or from several.
 */
function synthesisAnswer(user: string, scenario: MockScenario): string {
  const block = user.split(/\n\n---\n\n/)[0] ?? "";
  const rows = [...block.matchAll(/^\[(P\d+)\] \(([^)]*)\) ([^\n]*)\n([^\n]*)/gm)].map((m) => ({ marker: m[1], cls: m[2], source: sourceOf(m[3]), text: m[4] }));
  const sources = [...new Set(rows.map((r) => r.source))];
  const first = (src: string) => rows.find((r) => r.source === src);
  const a = first(sources[0]);
  const b = first(sources[1] ?? sources[0]);
  if (!a || !b) return "The passages sent do not contain enough information for a synthesis.";
  const sameAsA = rows.filter((r) => r.source === a.source);
  const a2 = sameAsA[1] ?? a;
  const H = SECTION_HEADINGS;
  const common = `Both sources point the same way: ${gist(a.text)} [${a.marker}][${b.marker}].`;
  const single = `One source reports ${gist(a2.text)} [${a2.marker}].`;
  const gaps = "The passages sent do not say how large the effect is.";
  const interp = "Taken together this may suggest a wider pattern [AI].";
  switch (scenario) {
    case "synth_conflict":
      return `## ${H.differences}\nOne source reports ${gist(a.text)} [${a.marker}]. Another source reports ${gist(b.text)} [${b.marker}].\n## ${H.gaps}\n${gaps}\n`;
    case "synth_common_one_source":
      return `## ${H.common}\nThe source reports ${gist(a.text)} [${a.marker}][${a2.marker}].\n`;
    case "synth_single_many_sources":
      return `## ${H.single}\nThe sources report ${gist(a.text)} [${a.marker}][${b.marker}].\n`;
    case "synth_interp_untagged":
      return `## ${H.common}\n${common}\n## ${H.interpretation}\nThis points to a wider pattern.\n`;
    case "synth_interp_in_findings":
      return `## ${H.common}\n${common} This is probably general [AI].\n`;
    case "synth_unknown_heading":
      return `## ${H.common}\n${common}\n## Methodology notes\nThe sources use different methods [${a.marker}].\n`;
    case "synth_no_headings":
      return `The first source reports ${gist(a.text)} [${a.marker}]. The second source reports ${gist(b.text)} [${b.marker}].`;
    case "synth_cutoff_mid_heading":
      return `## ${H.common}\n${common}\n## Differences and confl`;
    case "synth_uncovered_source":
      return `## ${H.single}\n${single}\n## ${H.gaps}\n${gaps}\n`;
    case "synth_long_all_sections": {
      const many = rows.slice(0, 6).map((r, i) => `Point ${i + 1} is reported in the research [${r.marker}].`).join(" ");
      return `## ${H.common}\n${common} ${many}\n## ${H.differences}\nOne source reports ${gist(a.text)} [${a.marker}]. Another reports ${gist(b.text)} [${b.marker}].\n## ${H.single}\n${single}\n## ${H.gaps}\n${gaps}\n## ${H.interpretation}\n${interp} It could also be a coincidence [AI].\n## Further reading\nThe sources differ in scope [${b.marker}].\n`;
    }
    default:
      return `## ${H.common}\n${common}\n## ${H.single}\n${single}\n## ${H.gaps}\n${gaps}\n## ${H.interpretation}\n${interp}\n`;
  }
}

/** The answer the mock gives: cites up to two passages found in the prompt. */
export function mockAnswer(user: string, scenario: MockScenario, system?: string): string {
  if (scenario.startsWith("synth_")) return synthesisAnswer(user, scenario);
  if (system === SYNTHESIS_SYSTEM_PROMPT) return synthesisAnswer(user, "synth_basic");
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

      const answer = mockAnswer(req.user, scenario, req.system);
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
        if (scenario === "cutoff_in_quote" || scenario === "synth_cutoff_mid_heading") return; // the stream ends inside an open quotation or a heading line, with no finish
        if (scenario !== "no_usage") yield { type: "usage", inputTokens: estimateTokens(req.system + req.user), outputTokens: estimateTokens(sent) };
        yield { type: "finish", reason: scenario === "length" ? "length" : "stop" };
      }
      return { headers, events: events() };
    },
  };
}
