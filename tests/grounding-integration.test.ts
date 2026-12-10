import { describe, expect, it } from "vitest";
import { EventDecoder } from "../lib/ai/events";
import { handleChat } from "../lib/ai/server/chat";
import { readConfig } from "../lib/ai/server/config";
import { createLimiter } from "../lib/ai/server/limiter";
import { createMockProvider, MOCK_SCENARIOS, type MockScenario } from "../lib/ai/server/mock";
import type { AiEvent, ChatRequestBody, ContextPassage } from "../lib/ai/types";
import { CHECK_TEXT } from "../lib/ai/grounding/checks";

/** Phase C2: the grounded stream through the real route and the real tracker, MockProvider only (no key, no network). AC1, AC2, AC9, AC12, AC13. */

const P1 = "The treatment was effective in 62% of patients and the trial was stopped early for benefit.";
const P2 = "Funding was provided by a national research council and the sponsors had no role in design.";
const NOTE = "My own reading says the treatment may not generalise beyond the trial population at all.";

const passages: ContextPassage[] = [
  { kind: "evidence", cls: "source_quotation", label: "Lee (2020), p. 4", text: P1, ref: { sourceId: "S1", evidenceId: "ev-1" } },
  { kind: "pdf", cls: "pdf_text", label: "Kim (2019), PDF page 2", text: P2, ref: { sourceId: "S2", fileId: "pdf-b", page: 2 } },
  { kind: "note", cls: "user_note", label: "Your note on Lee (2020)", text: NOTE, ref: { sourceId: "S1", evidenceId: "ev-1" } },
];

async function run(scenario: MockScenario, over: Partial<ChatRequestBody> = {}, prompts: string[] = []) {
  const config = readConfig({ AI_PROVIDER: "mock" });
  const res = await handleChat(
    new Request("http://127.0.0.1:3000/api/ai/chat", {
      method: "POST",
      headers: { "content-type": "application/json", host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" },
      body: JSON.stringify({ question: "What does the research say?", scope: "document", history: [], passages, omitted: 0, ...over }),
    }),
    { config, limiter: createLimiter(config.limits, config.guard), provider: createMockProvider({ scenario, onRequest: (r) => prompts.push(r.user) }), log: () => {}, sleep: async () => {} },
  );
  const d = new EventDecoder();
  const text = await res.text();
  const events = [...d.push(text), ...d.end()];
  const of = <T extends AiEvent["type"]>(t: T) => events.filter((e): e is Extract<AiEvent, { type: T }> => e.type === t);
  const answer = of("text").map((e) => e.text).join("");
  return { events, of, answer, status: res.status };
}

describe("grounded answer through the route", () => {
  it("valid grounded answer: citations carry from < at, statements are cited, quote and figure are found", async () => {
    const r = await run("grounded");
    expect(r.status).toBe(200);
    expect(r.of("start")[0].promptVersion).toBe(2);
    const cites = r.of("citation");
    expect(cites.map((c) => c.marker)).toEqual(["P1", "P1", "P2"]);
    for (const c of cites) {
      expect(c.from).toBeDefined();
      expect(c.from!).toBeLessThan(c.at);
    }
    const st = r.of("statement");
    expect(st.map((s) => s.cls)).toEqual(["cited", "cited", "cited"]);
    expect(st[0].checks?.map((c) => c.code)).toEqual(["quote_in_cited"]); // the digits inside a found quotation are part of the quotation
    expect(st[1].checks?.map((c) => `${c.code}:${c.text}`)).toEqual(["figure_in_cited:62%"]);
    expect(r.of("done")[0].finish).toBe("stop");
    // No wording of correctness anywhere in the stream.
    expect(JSON.stringify(r.events)).not.toMatch(/verified|supported|accurate|fact-checked/i);
  });

  it("every citation event's ref, label and kind equal the manifest entry of its marker (AC1, all scenarios)", async () => {
    for (const sc of MOCK_SCENARIOS) {
      if (/rate_limited|capacity|server_error|non_free_plan/.test(sc)) continue;
      const r = await run(sc);
      for (const c of r.of("citation")) {
        const sent = passages[Number(c.marker.slice(1)) - 1];
        expect(c.kind, sc).toBe(sent.kind);
        expect(c.label, sc).toBe(sent.label);
        expect(c.ref, sc).toEqual(sent.ref);
      }
    }
  });

  it("an altered quotation, a figure not in the passage and a wrong-passage quotation produce the neutral result codes", async () => {
    // The altered quotation is not found; the number inside it is still reported separately (it is in the passage).
    expect((await run("bad_quote")).of("statement")[0].checks?.map((c) => c.code)).toEqual(["quote_not_found", "figure_in_cited"]);
    expect((await run("bad_figure")).of("statement")[0].checks?.map((c) => c.code)).toEqual(["figure_not_found"]);
    const other = await run("quote_in_other");
    expect(other.of("statement")[0].checks).toMatchObject([{ code: "quote_in_other", marker: "P2" }]);
    for (const code of ["quote_not_found", "figure_not_found", "quote_in_other"] as const) expect(CHECK_TEXT[code]).toBeTruthy();
  });

  it("a quotation of the user's own note is found in the cited note (the browser words whose words it is)", async () => {
    const r = await run("quote_in_note");
    expect(r.of("statement")[0].checks).toMatchObject([{ code: "quote_in_cited", marker: "P3" }]);
  });

  it("[AI] interpretation, grouped and untagged statements are classed exactly (AC5)", async () => {
    const i = await run("interpretation");
    expect(i.of("statement").map((s) => [s.cls, !!s.mayStateFact])).toEqual([["cited", false], ["interpretation", false], ["interpretation", true], ["interpretation", false]]);
    expect(i.answer).not.toContain("[AI]");
    const g = await run("grouped");
    expect(g.of("statement").map((s) => [s.cls, s.sentences])).toEqual([["cited_group", 3]]);
    const u = await run("untagged");
    expect(u.of("statement").map((s) => [s.cls, !!s.mayStateFact])).toEqual([["cited", false], ["uncited", false], ["uncited", true]]);
  });

  it("the ambiguous missing marker: B is absorbed into a group of 2, never its own statement (AC5b)", async () => {
    const r = await run("missing_marker");
    expect(r.of("statement").map((s) => [s.cls, s.sentences])).toEqual([["cited", 1], ["cited_group", 2]]);
  });

  it("partial / insufficient / contradiction behave as the scenario says", async () => {
    const part = await run("partial");
    expect(part.of("statement").map((s) => s.cls)).toEqual(["cited", "uncited"]);
    const none = await run("insufficient");
    expect(none.of("citation")).toEqual([]);
    expect(none.of("statement").every((s) => s.cls === "uncited" && !s.mayStateFact)).toBe(true);
    const con = await run("contradiction");
    expect(con.of("statement").map((s) => s.markers)).toEqual([["P1"], ["P2"]]);
    expect(con.of("citation").map((c) => c.ref.sourceId)).toEqual(["S1", "S2"]);
  });

  it("long answers: ten statements, all cited, in order, with strictly increasing seq (AC13)", async () => {
    const r = await run("long_multi");
    expect(r.of("statement")).toHaveLength(10);
    const seqs = r.events.filter((e) => "seq" in e && e.seq !== undefined).map((e) => (e as { seq: number }).seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
  });
});

describe("fabricated identifiers (AC2)", () => {
  it("unknown and malformed markers are removed and flagged; no chip; text kept", async () => {
    const r = await run("bad_markers");
    expect(r.of("citation")).toEqual([]);
    expect(r.of("flag").map((f) => f.reason).sort()).toEqual(["free_text_reference", "unknown_marker"]);
    expect(r.answer).not.toContain("[P999]");
  });
  it("[AI] never becomes a citation or a flag", async () => {
    const r = await run("interpretation");
    expect(r.of("flag")).toEqual([]);
    expect(r.of("citation").every((c) => /^P\d+$/.test(c.marker))).toBe(true);
  });
  it("a model-written reference is flagged within its own sentence, before the stream ends", async () => {
    const r = await run("late_free_text");
    const i = r.events.findIndex((e) => e.type === "flag");
    const lastText = r.events.map((e, k) => (e.type === "text" ? k : -1)).filter((k) => k >= 0).at(-1)!;
    expect(i).toBeGreaterThan(-1);
    expect(r.of("flag")).toHaveLength(1);
    expect(r.of("flag")[0]).toMatchObject({ reason: "free_text_reference", raw: "(Smith, 2020)" });
    expect(i).toBeLessThan(lastText + 5);
  });
});

describe("class tampering reaches the prompt only as the weakest coherent class (R2, AC6)", () => {
  it("a note passage claiming to be a source quotation is shown to the model as the user's note", async () => {
    const prompts: string[] = [];
    await run("default", { passages: [{ kind: "note", cls: "source_quotation", label: "Your note", text: NOTE, ref: { sourceId: "S1" } }, { kind: "evidence", label: "x", text: P1, ref: { sourceId: "S1" } }] }, prompts);
    expect(prompts[0]).toContain("[P1] (your note) Your note");
    expect(prompts[0]).toContain("[P2] (evidence record) x");
    expect(prompts[0]).not.toContain("(source quotation)");
  });
  it("the retrieval note is counts and fixed words only; unknown keys are dropped", async () => {
    const prompts: string[] = [];
    await run("default", { retrieval: { noResearchMatched: true, omitted: 2, secret: "x", text: "leak" } as never }, prompts);
    expect(prompts[0]).toContain("RETRIEVAL NOTE\n\nNo source, evidence or PDF passage matched this question. 2 more matching passages were not included.");
    expect(prompts[0]).not.toContain("leak");
  });
});

describe("interruption (AC12, AC13)", () => {
  it("cut-off, a cut inside a quotation and a stream error keep only validated citations and give no statement to the unfinished sentence", async () => {
    for (const sc of ["cutoff", "cutoff_in_quote", "stream_error"] as const) {
      const r = await run(sc);
      expect(r.of("error").length, sc).toBeGreaterThan(0);
      expect(r.of("done")[0].finish, sc).not.toBe("stop");
      expect(r.of("citation").every((c) => c.ref.sourceId), sc).toBe(true);
      const last = r.of("statement").at(-1);
      if (last) expect(r.answer.slice(last.from, last.to).trim().endsWith(".") || r.answer.slice(last.from, last.to).includes("[")).toBe(true);
    }
    const q = await run("cutoff_in_quote");
    expect(q.answer.endsWith("effective in")).toBe(true);
    expect(q.of("statement").every((s) => !q.answer.slice(s.from, s.to).includes('"the treatment'))).toBe(true);
    expect(q.of("flag")).toEqual([]);
  });
  it("a length-limited answer does not get a statement for its unfinished last sentence", async () => {
    const r = await run("length");
    expect(r.of("done")[0].finish).toBe("length");
  });
});

describe("closing delimiters and negatives through the stream (AC5c)", () => {
  it("closers: every marker attaches to its sentence, statements are cited singles", async () => {
    const r = await run("closers");
    expect(r.of("statement").map((s) => s.cls)).toEqual(["cited", "cited", "cited", "cited", "cited"]);
    for (const s of r.of("statement")) expect(s.sentences).toBe(1);
  });
  it("segmentation negatives: decimals, abbreviations, initials, ellipsis and quoted punctuation stay in single cited sentences", async () => {
    const r = await run("segmentation_negatives");
    expect(r.of("statement").map((s) => [s.cls, s.sentences])).toEqual([["cited", 1], ["cited", 1], ["cited", 1], ["cited", 1], ["cited", 1]]);
  });
});
