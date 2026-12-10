import { describe, expect, it } from "vitest";
import { checkStatement } from "../lib/ai/grounding/checks";
import { createCitationTracker } from "../lib/ai/citations";
import { endAnswer, initialAnswer, reduceAnswer, sending } from "../lib/ai/client/chat-state";
import { mockAnswer, MOCK_SCENARIOS, type MockScenario } from "../lib/ai/server/mock";
import { buildManifest } from "../lib/ai/server/passages";
import type { AiEvent, ContextPassage } from "../lib/ai/types";

/** Acceptance corpora (Revision 4): AC2 (>= 30 inputs), AC3 (>= 40), AC4 (>= 25), AC12 (every split), AC13 (interruption). */

const p = (marker: string, text: string, label = "Lee (2020), p. 4") => ({ marker, text, label });

/* ---------- AC2 ---------- */

const two: ContextPassage[] = [
  { kind: "evidence", label: "Lee (2020), p. 4", text: "One.", ref: { sourceId: "S1", evidenceId: "e1" } },
  { kind: "pdf", label: "Kim (2019), PDF page 2", text: "Two.", ref: { sourceId: "S2", fileId: "f", page: 2 } },
];
const manifest = buildManifest(two);
const stream = (chunks: string[], complete = true) => {
  const t = createCitationTracker(manifest);
  const ev: AiEvent[] = [];
  for (const c of chunks) ev.push(...t.push(c));
  ev.push(...t.end({ complete }));
  return ev;
};
const cites = (ev: AiEvent[]) => ev.filter((e) => e.type === "citation").map((e) => (e as { marker: string }).marker);
const flagsOf = (ev: AiEvent[]) => ev.filter((e) => e.type === "flag") as Extract<AiEvent, { type: "flag" }>[];

describe("AC2: no chip is produced from a marker that is not in the manifest (corpus of 40)", () => {
  const none = [
    "[P0]", "[P3]", "[P99]", "[P999]", "[P1000]", "[P10000]", "[P00]", "[p1]", "[P 1]", "[P1 ]", "[ P1]", "[P-1]", "[P1a]", "[P1,P2]", "[P1;P2]", "[PP1]",
    "[AI1]", "[A]", "[ai]", "[Ai]", "[AI ]", "[AI-1]", "(P1)", "P1", "[P1", "[P", "[AI", "[P١]", "[Ｐ１]", "[1]", "[S1]", "[ev-1]", "[AI][P5]", "[P5][AI]", "[P5][P6]",
    "(Smith, 2020) [P7]", "[[P3]]", "[AI][AI]", "[AI]",
  ];
  it("the corpus has at least 30 inputs, all of them yield zero citations (whole and character by character)", () => {
    expect(none.length).toBeGreaterThanOrEqual(30);
    for (const m of none) {
      const text = `A claim ${m} follows.`;
      expect(cites(stream([text])), m).toEqual([]);
      expect(cites(stream([...text])), `${m} (char by char)`).toEqual([]);
    }
  });
  it("[AI] never produces a citation or a flag", () => {
    for (const m of ["[AI]", "[AI][AI]", "text [AI] more [AI]."]) {
      const ev = stream([`Some claim ${m}`]);
      expect(cites(ev), m).toEqual([]);
      expect(flagsOf(ev), m).toEqual([]);
    }
  });
  it("controls: valid markers still resolve, in either order with [AI]", () => {
    expect(cites(stream(["Claim [P1]."]))).toEqual(["P1"]);
    // Established M4-A behaviour (ai-citations T3): a leading-zero spelling of an EXISTING marker names that same passage.
    expect(cites(stream(["Claim [P01]."]))).toEqual(["P1"]);
    expect(cites(stream(["Claim [P2][AI]."]))).toEqual(["P2"]);
    expect(cites(stream(["Claim [AI][P1]."]))).toEqual(["P1"]);
    expect(cites(stream([..."Claim [P1] and [P2]."]))).toEqual(["P1", "P2"]);
  });
  it("an unknown marker is removed from the text", () => {
    const t = createCitationTracker(manifest);
    t.push("Claim [P999] here.");
    t.end();
    expect(t.text).not.toContain("[P999]");
  });
});

/* ---------- AC3 ---------- */

describe("AC3: quotation check (corpus of 44)", () => {
  const cited = [p("P1", "The treatment was effective in most patients, and the trial was stopped early for benefit."), p("P3", "A well-known result: the long-term effect was small. The ﬁrst cohort was larger.")];
  const others = [p("P2", "Funding was provided by a national research council and the sponsors had no role in design.")];
  const code = (s: string) => checkStatement(s, cited, others).map((c) => c.code);
  const Q = "quote_in_cited";
  const N = "quote_not_found";
  const O = "quote_in_other";
  const cases: [string, string, string[]][] = [
    ["verbatim", '"The treatment was effective in most patients"', [Q]],
    ["lower case", '"the treatment was effective in most patients"', [Q]],
    ["upper case", '"THE TREATMENT WAS EFFECTIVE IN MOST PATIENTS"', [Q]],
    ["extra spaces", '"The  treatment   was effective  in most patients"', [Q]],
    ["a line break", '"The treatment was\neffective in most patients"', [Q]],
    ["curly quotes", "“The treatment was effective in most patients”", [Q]],
    ["in a sentence", 'The authors report that "the treatment was effective in most patients" overall.', [Q]],
    ["with the closing full stop", '"the trial was stopped early for benefit."', [Q]],
    ["with the comma kept", '"patients, and the trial was stopped"', [Q]],
    ["from the middle", '"was effective in most patients, and"', [Q]],
    ["from the end", '"was stopped early for benefit"', [Q]],
    ["padded inside the quotation", '"  the treatment was effective in most patients  "', [Q]],
    ["en dash for a hyphen", '"the long–term effect was small"', [Q]],
    ["non-breaking hyphen", '"a well‑known result: the long"', [Q]],
    ["ligature in the passage", '"the first cohort was larger"', [Q]],
    ["ellipsis, both parts found", '"The treatment was effective in most … trial was stopped early for benefit"', [Q, Q]],
    ["three dots, both parts found", '"The treatment was effective in most ... trial was stopped early for benefit"', [Q, Q]],
    ["bracketed insertion, both fragments found", '"The treatment was effective [in] most patients, and the trial was stopped"', [Q, Q]],
    ["two quotations, both found", '"the treatment was effective in most" and "the trial was stopped early for"', [Q, Q]],
    ["a word changed", '"The treatment was effective in many patients"', [N]],
    ["a word inserted", '"The treatment was highly effective in most patients"', [N]],
    ["a word removed", '"The treatment was effective in patients, and the"', [N]],
    ["words reordered", '"effective was the treatment in most patients"', [N]],
    ["a synonym", '"The treatment was beneficial in most patients"', [N]],
    ["singular for plural", '"The treatment was effective in most patient"', [N]],
    ["a different tense", '"The treatment is effective in most patients"', [N]],
    ["a stray character", '"The treatment was effective in most patientsx"', [N]],
    ["the comma dropped", '"patients and the trial was stopped"', [N]],
    ["correct start, wrong end", '"The treatment was effective in most children"', [N]],
    ["wrong start, correct end", '"The therapy was effective in most patients"', [N]],
    ["a full paraphrase", '"The intervention worked for the majority of people"', [N]],
    ["one good, one bad", '"the treatment was effective in most" and "the trial was cancelled early for"', [Q, N]],
    ["a repeated bad quotation is reported once", '"stopped the trial early for benefit" and "stopped the trial early for benefit"', [N]],
    ["from another sent passage", '"Funding was provided by a national research council"', [O]],
    ["another passage, upper case", '"FUNDING WAS PROVIDED BY A NATIONAL RESEARCH COUNCIL"', [O]],
    ["another passage, from the middle", '"national research council and the sponsors had no role"', [O]],
    ["part cited, part other", '"The treatment was effective in most … sponsors had no role in design"', [Q, O]],
    ["three words: not checked", '"treatment was effective"', []],
    ["three altered words: not checked", '"treatment was ineffective"', []],
    ["no quotation", "The treatment worked for most patients.", []],
    ["an unbalanced quotation mark", 'The authors said "the treatment was effective in most patients', []],
    ["an empty quotation", 'She said "" and left.', []],
    ["a long altered quotation", '"The treatment was effective in most patients and the trial was never stopped early"', [N]],
  ];
  it("the corpus has at least 40 cases and every case gives exactly the expected results", () => {
    expect(cases.length).toBeGreaterThanOrEqual(40);
    for (const [name, text, want] of cases) expect(code(text), name).toEqual(want);
  });
  it("a number inside a quotation is reported separately only when the quotation is not found", () => {
    expect(code('"The treatment was effective in 62 patients"')).toEqual([N, "figure_not_found"]);
  });
});

/* ---------- AC4 ---------- */

describe("AC4: number check (corpus of 32)", () => {
  const cited = [p("P1", "Of 1,200 patients, 12.4% improved; the mean dose was 30 mg over 6 weeks across 2 sites (n = 45). Lee (2020) was the first report.", "Kim (2019), p. 4")];
  const others = [p("P2", "A different report had 77 patients and 5%.")];
  const codes = (s: string) => checkStatement(s, cited, others).map((c) => `${c.code}:${c.text}`);
  const F = "figure_in_cited";
  const X = "figure_not_found";
  const cases: [string, string, string[]][] = [
    ["plain whole number", "There were 45 patients in the group.", [`${F}:45`]],
    ["with thousands separator", "There were 1,200 patients.", [`${F}:1200`]],
    ["without the separator", "There were 1200 patients.", [`${F}:1200`]],
    ["a percentage", "12.4% improved.", [`${F}:12.4%`]],
    ["percent as a word", "12.4 percent improved.", [`${F}:12.4%`]],
    ["a decimal", "The effect was 12.4%.", [`${F}:12.4%`]],
    ["a dose", "The mean dose was 30 mg.", [`${F}:30`]],
    ["a duration", "It lasted 6 weeks.", [`${F}:6`]],
    ["a count", "It ran at 2 sites.", [`${F}:2`]],
    ["n equals", "(n = 45)", [`${F}:45`]],
    ["a year that is in the passage", "As Lee reported in 2020.", [`${F}:2020`]],
    ["a year that is only in the label", "As described in 2019.", [`${F}:2019`]],
    ["two found numbers", "30 mg over 6 weeks.", [`${F}:30`, `${F}:6`]],
    ["rounded percentage", "About 12% improved.", [`${X}:12%`]],
    ["a different decimal", "12.5% improved.", [`${X}:12.5%`]],
    ["a bare decimal where the passage has a percentage", "12.4 improved.", [`${X}:12.4`]],
    ["a different whole number", "There were 13 patients.", [`${X}:13`]],
    ["a look-alike prefix of 1,200", "There were 120 patients.", [`${X}:120`]],
    ["a look-alike suffix", "There were 200 patients.", [`${X}:200`]],
    ["a look-alike of 30", "The dose was 300 mg.", [`${X}:300`]],
    ["a look-alike of 6", "It lasted 60 weeks.", [`${X}:60`]],
    ["a look-alike of 2", "It ran at 20 sites.", [`${X}:20`]],
    ["a year not present", "As reported in 2021.", [`${X}:2021`]],
    ["a number only in another passage", "About 77 patients.", [`${X}:77`]],
    ["a percentage only in another passage", "About 5% improved.", [`${X}:5%`]],
    ["found and not found together", "45 patients, 99 events.", [`${F}:45`, `${X}:99`]],
    ["an ordinal is not a figure", "The 3rd group improved.", []],
    ["a list marker is not a figure", "1. The group improved.", []],
    ["no numbers", "The group improved.", []],
    ["a number word is not a figure", "Forty-five patients took part.", []],
    ["digits inside a found quotation", 'The paper says "the mean dose was 30 mg over 6 weeks".', ["quote_in_cited:the mean dose was 30 mg over 6 weeks"]],
    ["digits inside a quotation that is not found", 'The paper says "the mean dose was 31 mg over 6 weeks".', ["quote_not_found:the mean dose was 31 mg over 6 weeks", `${X}:31`, `${F}:6`]],
  ];
  it("the corpus has at least 25 cases and every case gives exactly the expected results", () => {
    expect(cases.length).toBeGreaterThanOrEqual(25);
    for (const [name, text, want] of cases) expect(codes(text), name).toEqual(want);
  });
});

/* ---------- AC12 ---------- */

describe("AC12: no chip before its marker is validated, at every split point of every marker", () => {
  const user = "PASSAGES\n\n[P1] (source quotation) Lee (2020), p. 4\nThe treatment was effective in 62% of patients and the trial was stopped early.\n\n[P2] (PDF text) Kim (2019), PDF page 2\nFunding was provided by a national research council.\n\n---\n\nQUESTION";
  const scenarios = MOCK_SCENARIOS.filter((s) => !/rate_limited|capacity|server_error|non_free_plan|no_usage|stream_error|cutoff|length|slow|bad_markers/.test(s)) as MockScenario[];
  it("two-chunk splits: a citation event appears only once the whole marker has been seen, and no marker text is ever emitted", () => {
    let splits = 0;
    for (const sc of scenarios) {
      const answer = mockAnswer(user, sc);
      const markers = [...answer.matchAll(/\[(?:P\d+|AI)\]/g)];
      for (let n = 0; n <= answer.length; n++) {
        const t = createCitationTracker(manifest);
        const ev = [...t.push(answer.slice(0, n))];
        const seen = markers.filter((m) => m.index! + m[0].length <= n && m[0] !== "[AI]" && /^\[P[12]\]$/.test(m[0])).length;
        expect(cites(ev).length, `${sc} @${n}`).toBeLessThanOrEqual(seen);
        const emitted = ev.filter((e) => e.type === "text").map((e) => (e as { text: string }).text).join("");
        expect(emitted, `${sc} @${n}`).not.toMatch(/\[P\d+\]|\[AI\]/);
        ev.push(...t.push(answer.slice(n)), ...t.end());
        expect(cites(ev).length, `${sc} whole`).toBe(markers.filter((m) => /^\[P[12]\]$/.test(m[0])).length);
        splits++;
      }
    }
    expect(splits).toBeGreaterThan(500);
  });
});

/* ---------- AC13 ---------- */

describe("AC13: an unfinished sentence gets no statement and no flag; replay adds nothing", () => {
  it("a reference in the unfinished last sentence is not flagged when the stream is cut", () => {
    const cut = stream(["First point is cited [P1]. Then it adds (Smith, 2020) in a sentence that never finishes"], false);
    expect(flagsOf(cut)).toEqual([]);
    expect(cut.filter((e) => e.type === "statement")).toHaveLength(1);
  });
  it("the same reference in a FINISHED sentence is flagged even when a later sentence is cut", () => {
    const ev = stream(["First point is cited [P1]. Then it adds (Smith, 2020). The next sentence never fini"], false);
    expect(flagsOf(ev).map((f) => f.raw)).toEqual(["(Smith, 2020)"]);
  });
  it("a complete answer flags it, once", () => {
    const ev = stream(["First point is cited [P1]. Then it adds (Smith, 2020) here"], true);
    expect(flagsOf(ev).map((f) => f.raw)).toEqual(["(Smith, 2020)"]);
  });
  it("an unfinished sentence inside an open quotation is neither a statement nor flagged", () => {
    const ev = stream(['It says "the treatment (Smith, 2020) was effective in'], false);
    expect(ev.filter((e) => e.type === "statement")).toEqual([]);
    expect(flagsOf(ev)).toEqual([]);
  });
  it("replaying every event a second time does not duplicate a citation, a statement or a flag", () => {
    const ev = stream(["Claim one is cited [P1]. Another adds (Smith, 2020). A third is cited [P2]."]);
    const sent = [
      { marker: "P1", kind: "evidence" as const, label: two[0].label, ref: two[0].ref, quote: "One." },
      { marker: "P2", kind: "pdf" as const, label: two[1].label, ref: two[1].ref, quote: "Two." },
    ];
    let s = sending(initialAnswer());
    for (const e of [{ type: "start", requestId: "r", model: "m", passages: 2, omitted: 0 } as AiEvent, ...ev, ...ev]) s = reduceAnswer(s, e, sent);
    s = endAnswer(s, false);
    expect(s.citations).toHaveLength(2);
    expect(s.flags).toHaveLength(1);
    expect(s.statements).toHaveLength(2); // the middle sentence is absorbed into the second statement (grouped)
  });
});
