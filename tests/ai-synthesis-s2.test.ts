import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DEFAULT_BUDGET, estimateTokens, MAX_QUESTION_CHARS } from "../lib/ai/budget";
import { createCitationTracker } from "../lib/ai/citations";
import { promptOverheadTokens, retrievalNoteTokens } from "../lib/ai/context";
import { EventDecoder, parseEventLine } from "../lib/ai/events";
import { formatUserMessage, promptFor, PROMPT_VERSION, retrievalNoteText, SYNTHESIS_NOTE_RESERVE_CHARS, SYNTHESIS_PROMPT_RESERVE_TOKENS, SYNTHESIS_PROMPT_VERSION, SYNTHESIS_SYSTEM_PROMPT, SYSTEM_PROMPT } from "../lib/ai/prompt";
import type { ResearchSnapshot } from "../lib/ai/retrieval/collect";
import { handleChat, type ChatDeps } from "../lib/ai/server/chat";
import { readConfig } from "../lib/ai/server/config";
import { createLimiter } from "../lib/ai/server/limiter";
import { createMockProvider, mockAnswer, MOCK_SCENARIOS, type MockScenario } from "../lib/ai/server/mock";
import { buildManifest, buildPrompt } from "../lib/ai/server/passages";
import { parseChatBody } from "../lib/ai/server/validate";
import { OTHER_SECTION_TITLE, parseHeadingLine, SECTION_HEADINGS, SECTION_ORDER } from "../lib/ai/synthesis/sections";
import { selectForSynthesis } from "../lib/ai/synthesis/select";
import type { AiEvent, ChatRequestBody, SectionId } from "../lib/ai/types";
import type { Evidence, PdfFile } from "../lib/types";
import { att, project, src, T0 } from "./helpers";

/** M4-D S2: synthesis prompt, server path, sections in the tracker, mock scenarios. No key, no network. */

const ev = (id: string, sourceId: string, excerpt: string, over: Partial<Evidence> = {}): Evidence => ({ id, sourceId, type: "finding", excerpt, notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0, ...over });
const AUTHORS = ["Lovelace", "Babbage", "Turing", "Hopper", "Knuth", "Dijkstra", "Liskov", "Ritchie"];

/** A workspace of n sources with distinct authors (so labels differ) and several captured records each. */
function workspace(n: number, perSource: number, textWords = 40, over: Partial<ResearchSnapshot> = {}): ResearchSnapshot {
  const ids = Array.from({ length: n }, (_, i) => `S${i + 1}`);
  return {
    projects: [project("p1", { d1: "<p>Draft.</p>" })],
    activeDocId: "d1",
    sources: ids.map((id, i) => src(id, { title: `Study ${id}`, authors: [{ given: "A", family: AUTHORS[i % AUTHORS.length] }], year: 2000 + i })),
    attachments: ids.map((id) => att("d1", id)),
    evidence: ids.flatMap((id) => Array.from({ length: perSource }, (_, k) => ev(`${id}-e${k}`, id, `${id} finding ${k}: ${Array.from({ length: textWords }, (_, w) => `word${w}`).join(" ")}.`, { createdAt: T0 + k }))),
    evidenceLinks: [],
    files: [] as PdfFile[],
    readPages: async () => undefined,
    ...over,
  };
}

async function request(n: number, perSource: number, opts: { focus?: string; words?: number; snapshot?: ResearchSnapshot } = {}) {
  const snapshot = opts.snapshot ?? workspace(n, perSource, opts.words);
  const sel = await selectForSynthesis({ snapshot, pdfLibrary: "ready", sourceIds: snapshot.sources.map((s) => s.id).slice(0, n), focus: opts.focus });
  if (!sel.ok) throw new Error(sel.reason);
  return sel;
}

/* ---------- S-AC5: the prompt, measured for real ---------- */

describe("S-AC5 prompt size", () => {
  it("the synthesis system prompt is within the 800-token reserve (measured, not assumed)", () => {
    const t = estimateTokens(SYNTHESIS_SYSTEM_PROMPT);
    expect(SYNTHESIS_PROMPT_RESERVE_TOKENS).toBe(800);
    expect(t).toBeLessThanOrEqual(SYNTHESIS_PROMPT_RESERVE_TOKENS);
    expect(t).toBeGreaterThan(600); // it really is the full prompt, not a stub
  });
  it("the prompt names exactly the five sections, in order, with the exact headings", () => {
    const lines = SYNTHESIS_SYSTEM_PROMPT.split("\n").filter((l) => l.startsWith("## "));
    expect(lines).toEqual(SECTION_ORDER.map((id) => `## ${SECTION_HEADINGS[id]}`));
    expect(SYNTHESIS_SYSTEM_PROMPT).not.toMatch(/###/);
    expect(SYNTHESIS_SYSTEM_PROMPT).not.toMatch(/theme/i);
  });
  it("the chat prompt and version are unchanged (byte-identical to M4-C)", () => {
    expect(PROMPT_VERSION).toBe(2);
    // Recorded from the M4-C prompt at commit f68472f^ (before any S2 change).
    expect(createHash("sha256").update(SYSTEM_PROMPT).digest("hex")).toBe("b79b0191ef55b82fa8ecd19bf251c2af33f6173f5f63153ccb7f6791e1226e1a");
    expect(promptFor("chat")).toEqual({ system: SYSTEM_PROMPT, version: 2 });
    expect(promptFor(undefined).system).toBe(SYSTEM_PROMPT);
    expect(promptFor("synthesis")).toEqual({ system: SYNTHESIS_SYSTEM_PROMPT, version: SYNTHESIS_PROMPT_VERSION });
    expect(SYNTHESIS_PROMPT_VERSION).toBe(1);
  });

  // The whole request the model receives is system + user, exactly as the server assembles it from the browser body.
  const assembled = (body: ChatRequestBody) => {
    const parsed = parseChatBody(JSON.parse(JSON.stringify(body)), DEFAULT_BUDGET);
    if (!parsed.ok) throw new Error(parsed.message);
    const b = parsed.body;
    const manifest = buildManifest(b.passages);
    const prompt = buildPrompt(manifest, b.history, b.question, b.retrieval, b.task);
    return { prompt, total: estimateTokens(prompt.system) + estimateTokens(prompt.user), body: b };
  };

  const cases: [string, () => Promise<Awaited<ReturnType<typeof request>>>][] = [
    ["2 sources, 3 passages each", () => request(2, 3)],
    ["8 sources, 3 passages each, long text", () => request(8, 3, { words: 160 })],
    ["8 sources, many tiny passages", () => request(8, 6, { words: 3 })],
    ["8 sources with a maximum-length focus (it is capped at 300 characters)", () => request(8, 3, { focus: "x".repeat(MAX_QUESTION_CHARS - 1), words: 120 })],
    ["5 sources with a long focus sentence", () => request(5, 3, { focus: "How do the sources differ on method and sample size? ".repeat(8) })],
  ];
  for (const [name, make] of cases) {
    it(`the real assembled prompt (system + user) fits the input budget and never exceeds the browser's estimate: ${name}`, async () => {
      const sel = await make();
      const { prompt, total, body } = assembled(sel.body);
      expect(prompt.system).toBe(SYNTHESIS_SYSTEM_PROMPT);
      // The user message carries every passage heading (class + source label), the passage text, the retrieval note and the question.
      for (const p of body.passages) expect(prompt.user).toContain(p.label);
      expect(prompt.user).toContain(`QUESTION\n\n${body.question}`);
      expect(prompt.user).not.toContain("EARLIER IN THIS CONVERSATION");
      expect(total).toBeLessThanOrEqual(sel.estimatedInputTokens);
      expect(total).toBeLessThanOrEqual(DEFAULT_BUDGET.maxInputTokens);
      // The server's own refusal threshold (chat.ts) is not reached either.
      expect(total).toBeLessThanOrEqual(DEFAULT_BUDGET.maxInputTokens * 1.1);
    });
  }
  it("the scaffolding around passages (headings, note, question frame) is within the reserves the browser budgets", () => {
    const noPassages = formatUserMessage([], [], "", { noResearchMatched: true, omitted: 99999, pdfsWithoutText: 99999, sourcesSelected: 8, sourcesWithoutText: 8, sourcesOmittedForBudget: 8 });
    const scaffold = estimateTokens(noPassages) + estimateTokens(SYNTHESIS_SYSTEM_PROMPT);
    expect(scaffold).toBeLessThanOrEqual(promptOverheadTokens("synthesis") + retrievalNoteTokens("synthesis") + estimateTokens("(none: nothing in the research library matched this question)"));
    expect(retrievalNoteText({ noResearchMatched: true, omitted: 99999, pdfsWithoutText: 99999, sourcesSelected: 8, sourcesWithoutText: 8, sourcesOmittedForBudget: 8 }).length).toBeLessThanOrEqual(SYNTHESIS_NOTE_RESERVE_CHARS);
  });
});

/* ---------- sections in the tracker ---------- */

const manifest = buildManifest([
  { kind: "evidence", cls: "captured_finding", label: "Lovelace (2000), p. 1", text: "Alpha result.", ref: { sourceId: "S1", evidenceId: "a" } },
  { kind: "evidence", cls: "captured_finding", label: "Babbage (2001), p. 2", text: "Beta result.", ref: { sourceId: "S2", evidenceId: "b" } },
]);

function runTracker(chunks: string[], opts: { sections: boolean } = { sections: true }, complete = true) {
  const t = createCitationTracker(manifest, opts);
  const events: AiEvent[] = [];
  for (const c of chunks) events.push(...t.push(c));
  events.push(...t.end({ complete }));
  return { t, events };
}
const sectionsOf = (events: AiEvent[]) => events.filter((e): e is Extract<AiEvent, { type: "section" }> => e.type === "section");
const ANSWER = "## Common findings\nBoth agree [P1][P2].\n## Differences and conflicts\nOne reports A [P1]. Another reports B [P2].\n## Interpretation (AI)\nThis may matter [AI].\n";

describe("S-AC6 headings are recognised only on complete lines", () => {
  it("at every split offset of the whole answer, the same sections and the same text result", () => {
    const whole = runTracker([ANSWER]);
    for (let n = 0; n <= ANSWER.length; n++) {
      const split = runTracker([ANSWER.slice(0, n), ANSWER.slice(n)]);
      expect(split.t.text, `@${n}`).toBe(whole.t.text);
      expect(sectionsOf(split.events).map((s) => [s.id, s.title, s.at]), `@${n}`).toEqual(sectionsOf(whole.events).map((s) => [s.id, s.title, s.at]));
    }
  });
  it("character-by-character streaming gives the same result", () => {
    const whole = runTracker([ANSWER]);
    const chars = runTracker([...ANSWER]);
    expect(chars.t.text).toBe(whole.t.text);
    expect(sectionsOf(chars.events).map((s) => s.at)).toEqual(sectionsOf(whole.events).map((s) => s.at));
  });
  it("a heading is never part of the text or of a statement; its line becomes a line break", () => {
    const { t, events } = runTracker([ANSWER]);
    expect(t.text).not.toContain("##");
    expect(t.text).not.toContain("Common findings");
    // Markers are removed where they stood (as in chat); each heading line became one extra line break.
    expect(t.text).toBe("Both agree .\n\nOne reports A . Another reports B .\n\nThis may matter .\n");
    for (const e of events) if (e.type === "statement") expect(t.text.slice(e.from, e.to)).not.toMatch(/##|findings|conflicts/i);
    // Text events, joined, equal the tracker text (what the browser shows).
    expect(events.filter((e) => e.type === "text").map((e) => (e as { text: string }).text).join("")).toBe(t.text);
  });
  it("section events carry marker-free offsets that point at the first character of the section", () => {
    const { t, events } = runTracker([ANSWER]);
    const secs = sectionsOf(events);
    expect(secs.map((s) => s.id)).toEqual(["common", "differences", "interpretation"]);
    expect(secs.map((s) => s.title)).toEqual(["Common findings", "Differences and conflicts", "Interpretation (AI)"]);
    expect(t.text.slice(secs[0].at, secs[0].at + 4)).toBe("Both");
    expect(t.text.slice(secs[1].at, secs[1].at + 3)).toBe("One");
    expect(t.text.slice(secs[2].at, secs[2].at + 4)).toBe("This");
    for (const s of secs) expect(t.text.slice(0, s.at)).not.toMatch(/\[P\d+\]|\[AI\]/);
  });
  it("a stream cut inside a heading line discards the partial line: no text, no section", () => {
    const { t, events } = runTracker(["## Common findings\nBoth agree [P1][P2].\n## Differences and confl"], { sections: true }, false);
    expect(sectionsOf(events).map((s) => s.id)).toEqual(["common"]);
    expect(t.text).not.toContain("confl");
    expect(t.text).toBe("Both agree .\n");
  });
  it("statements of a finished section are final as soon as the next heading line completes (no end() needed)", () => {
    const t = createCitationTracker(manifest, { sections: true });
    const first = t.push("## Common findings\nBoth agree [P1][P2].");
    expect(first.filter((e) => e.type === "statement")).toHaveLength(0); // the sentence may still continue
    const second = t.push("\n## Differences and conflicts\n");
    expect(second.filter((e) => e.type === "statement")).toHaveLength(1);
    expect(second.filter((e) => e.type === "section")).toHaveLength(1);
  });
});

describe("S-AC7 unknown headings", () => {
  it("become `other` with a clamped title and are never presented as a standard section", () => {
    const long = "A".repeat(100);
    const { events, t } = runTracker([`## Methodology notes\nText [P1].\n## ${long}\nMore [P2].\n`]);
    const s = sectionsOf(events);
    expect(s.map((x) => x.id)).toEqual(["other", "other"]);
    expect(s[0].title).toBe("Methodology notes");
    expect(s[1].title.length).toBeLessThanOrEqual(60);
    expect(t.text).not.toContain("Methodology");
  });
  it("a heading with a marker, [AI], a digit or a quotation mark is not accepted as a label", () => {
    for (const h of ["## Results [P1]", "## Notes [AI]", "## Section 2", '## The "best" study', "## “Quoted” heading"]) {
      const { events } = runTracker([`${h}\nBody [P1].\n`]);
      const s = sectionsOf(events);
      expect(s, h).toHaveLength(1);
      expect(s[0].id).toBe("other");
      expect(s[0].title).toBe(OTHER_SECTION_TITLE);
    }
  });
  it("markers inside a heading are flagged, not cited", () => {
    const { events } = runTracker(["## Results [P1]\nBody [P1].\n"]);
    expect(events.filter((e) => e.type === "flag").length).toBeGreaterThan(0);
    expect(events.filter((e) => e.type === "citation")).toHaveLength(1); // only the body citation
  });
  it("S-AC28 any ### line, theme-style heading or other level is `other`; nothing like a theme exists", () => {
    for (const h of ["### Attention", "#### Deep", "# Title", "##Common findings extra"]) {
      const s = sectionsOf(runTracker([`${h}\nBody [P1].\n`]).events);
      expect(s[0].id, h).toBe("other");
    }
    const ids: SectionId[] = ["common", "differences", "single", "gaps", "interpretation", "other"];
    expect(ids).toHaveLength(6);
    expect(Object.keys(SECTION_HEADINGS)).toEqual(["common", "differences", "single", "gaps", "interpretation"]);
  });
  it("heading parsing is case-insensitive and ignores a trailing colon or closing hashes", () => {
    expect(parseHeadingLine("## common FINDINGS:").id).toBe("common");
    expect(parseHeadingLine("## Reported by one source only ##").id).toBe("single");
    expect(parseHeadingLine("## Not covered by the passages sent").id).toBe("gaps");
    expect(parseHeadingLine("#").title).toBe(OTHER_SECTION_TITLE);
  });
});

describe("S-AC8 and chat unchanged", () => {
  it("without the option, '#' lines are ordinary text and no section event exists", () => {
    const { t, events } = runTracker([ANSWER], { sections: false });
    expect(sectionsOf(events)).toHaveLength(0);
    expect(t.text).toContain("## Common findings");
  });
  it("the default tracker (what chat uses) equals an explicit sections:false tracker", () => {
    const a = createCitationTracker(manifest);
    const b = createCitationTracker(manifest, { sections: false });
    expect(JSON.stringify([...a.push(ANSWER), ...a.end()])).toBe(JSON.stringify([...b.push(ANSWER), ...b.end()]));
  });
  it("an answer with no headings behaves as a chat answer (statements and checks intact)", () => {
    const plain = "One reports A [P1]. Another reports B [P2].";
    const withSections = runTracker([plain]);
    const without = runTracker([plain], { sections: false });
    expect(JSON.stringify(withSections.events)).toBe(JSON.stringify(without.events));
    expect(sectionsOf(withSections.events)).toHaveLength(0);
  });
  it("S-AC9 a heading never makes a statement an interpretation", () => {
    const { events } = runTracker(["## Interpretation (AI)\nThis may matter [P1].\nThis too.\n"]);
    const st = events.filter((e): e is Extract<AiEvent, { type: "statement" }> => e.type === "statement");
    expect(st.map((s) => s.cls)).toEqual(["cited", "uncited"]);
  });
  it("the stream carries `section` through the event decoder", () => {
    const line = JSON.stringify({ type: "section", seq: 1, id: "common", title: "Common findings", at: 0 });
    expect(parseEventLine(line)).toMatchObject({ type: "section", id: "common" });
    expect(new EventDecoder().push(`${line}\n`)).toHaveLength(1);
  });
});

/* ---------- S-AC13: interrupted streams ---------- */

describe("S-AC13 interrupted or length-limited synthesis", () => {
  it("emits no statement or section for an unfinished line, and replaying seq values duplicates nothing", () => {
    const { events } = runTracker(["## Common findings\nBoth agree [P1][P2].\nAn unfinished sen"], { sections: true }, false);
    const st = events.filter((e) => e.type === "statement");
    expect(st).toHaveLength(1);
    const seqs = events.flatMap((e) => ("seq" in e && e.seq !== undefined ? [e.seq] : []));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  });
});

/* ---------- server path ---------- */

const body = (n: number, over: Partial<ChatRequestBody> = {}): ChatRequestBody => ({
  question: "Synthesise what the selected sources say.",
  scope: "project",
  history: [],
  task: "synthesis",
  passages: Array.from({ length: n }, (_, i) => ({ kind: "evidence" as const, cls: "captured_finding" as const, label: `${AUTHORS[i]} (200${i}), p. ${i + 1}`, text: `Finding number ${i + 1} reports a measured effect.`, ref: { sourceId: `S${i + 1}`, evidenceId: `e${i + 1}` } })),
  ...over,
});

function deps(onRequest?: (r: { system: string; user: string }) => void, scenario?: MockScenario): ChatDeps {
  const config = readConfig({ AI_PROVIDER: "mock" });
  return { config, limiter: createLimiter(config.limits, config.guard), provider: createMockProvider({ scenario, onRequest }), log: () => {}, sleep: async () => {}, requestId: () => "r1" };
}
const post = (b: unknown) => new Request("http://127.0.0.1:3000/api/ai/chat", { method: "POST", headers: { "content-type": "application/json", host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" }, body: JSON.stringify(b) });
async function events(res: Response): Promise<AiEvent[]> {
  const d = new EventDecoder();
  const text = await res.text();
  return [...d.push(text), ...d.end()];
}

describe("server: synthesis request", () => {
  it("validates 2 to 8 distinct sources and ignores history", () => {
    expect(parseChatBody(body(1), DEFAULT_BUDGET)).toMatchObject({ ok: false, status: 400 });
    expect(parseChatBody(body(2), DEFAULT_BUDGET)).toMatchObject({ ok: true });
    expect(parseChatBody(body(8), DEFAULT_BUDGET)).toMatchObject({ ok: true });
    const nine = body(8);
    nine.passages.push({ ...nine.passages[0], ref: { sourceId: "S9" } });
    expect(parseChatBody(nine, DEFAULT_BUDGET)).toMatchObject({ ok: false });
    const same = body(3);
    same.passages.forEach((p) => (p.ref = { ...p.ref, sourceId: "S1" }));
    expect(parseChatBody(same, DEFAULT_BUDGET)).toMatchObject({ ok: false });
    const h = parseChatBody(body(2, { history: [{ role: "user", text: "earlier" }] }), DEFAULT_BUDGET);
    expect(h.ok && h.body.history).toEqual([]);
    // Chat is not subject to the rule.
    expect(parseChatBody({ ...body(1), task: "chat" }, DEFAULT_BUDGET)).toMatchObject({ ok: true });
  });
  it("sends the synthesis prompt and streams sections; start carries the task and its own prompt version", async () => {
    let seen: { system: string; user: string } | undefined;
    const res = await handleChat(post(body(3)), deps((r) => (seen = r)));
    expect(res.status).toBe(200);
    const ev = await events(res);
    expect(seen?.system).toBe(SYNTHESIS_SYSTEM_PROMPT);
    expect(seen?.user).not.toContain("EARLIER IN THIS CONVERSATION");
    const start = ev.find((e) => e.type === "start") as Extract<AiEvent, { type: "start" }>;
    expect(start).toMatchObject({ task: "synthesis", promptVersion: 1, passages: 3 });
    const secs = sectionsOf(ev);
    expect(secs.map((s) => s.id)).toEqual(["common", "single", "gaps", "interpretation"]);
    const text = ev.filter((e) => e.type === "text").map((e) => (e as { text: string }).text).join("");
    expect(text).not.toMatch(/##|\[P\d|\[AI\]/);
    expect(ev.filter((e) => e.type === "citation").length).toBeGreaterThanOrEqual(3);
    expect(ev.at(-1)).toMatchObject({ type: "done", finish: "stop" });
  });
  it("chat is unchanged: chat prompt, prompt version 2, no task on start, no section events", async () => {
    let seen: { system: string } | undefined;
    const res = await handleChat(post({ ...body(2), task: undefined }), deps((r) => (seen = r)));
    const ev = await events(res);
    expect(seen?.system).toBe(SYSTEM_PROMPT);
    const start = ev.find((e) => e.type === "start") as Extract<AiEvent, { type: "start" }>;
    expect(start.promptVersion).toBe(2);
    expect("task" in start).toBe(false);
    expect(sectionsOf(ev)).toHaveLength(0);
  });
  it("a synthesis that is too large for the budget is refused before any provider call", async () => {
    const big = body(8, { passages: body(8).passages.map((p) => ({ ...p, text: "word ".repeat(400) })) });
    let called = false;
    const res = await handleChat(post(big), deps(() => (called = true)));
    expect([413]).toContain(res.status);
    expect(called).toBe(false);
  });
});

/* ---------- mock scenarios ---------- */

describe("mock synthesis scenarios", () => {
  const user = formatUserMessage(
    [
      { marker: "P1", kind: "evidence", cls: "captured_finding", label: "Lovelace (2000), p. 1", text: "Attention improves translation quality in most trials." },
      { marker: "P2", kind: "evidence", cls: "captured_finding", label: "Lovelace (2000), p. 2", text: "Training cost grows with sequence length." },
      { marker: "P3", kind: "evidence", cls: "captured_finding", label: "Babbage (2001), p. 4", text: "Recurrent models remain competitive on small data." },
    ],
    [],
    "Synthesise.",
  );
  const synth = MOCK_SCENARIOS.filter((s) => s.startsWith("synth_"));
  it("has the eleven planned scenarios", () => expect(synth).toHaveLength(11));
  it("with no scenario, a request using the synthesis prompt gets a sectioned answer", () => {
    expect(mockAnswer(user, "default", SYNTHESIS_SYSTEM_PROMPT)).toContain("## Common findings");
    expect(mockAnswer(user, "default", SYSTEM_PROMPT)).not.toContain("##");
  });
  for (const sc of synth) {
    it(`${sc}: markers exist and flow through the real tracker`, () => {
      const answer = mockAnswer(user, sc);
      const m = buildManifest([
        { kind: "evidence", cls: "captured_finding", label: "Lovelace (2000), p. 1", text: "Attention improves translation quality in most trials.", ref: { sourceId: "S1" } },
        { kind: "evidence", cls: "captured_finding", label: "Lovelace (2000), p. 2", text: "Training cost grows with sequence length.", ref: { sourceId: "S1" } },
        { kind: "evidence", cls: "captured_finding", label: "Babbage (2001), p. 4", text: "Recurrent models remain competitive on small data.", ref: { sourceId: "S2" } },
      ]);
      const t = createCitationTracker(m, { sections: true });
      const out = [...t.push(answer), ...t.end({ complete: sc !== "synth_cutoff_mid_heading" })];
      expect(out.filter((e) => e.type === "flag")).toEqual([]);
      if (sc === "synth_no_headings") expect(sectionsOf(out)).toHaveLength(0);
      else expect(sectionsOf(out).length).toBeGreaterThan(0);
    });
  }
  it("scenario behaviours: single source in Common, many sources in Single, uncovered source, unknown heading", () => {
    const cited = (sc: MockScenario) => [...mockAnswer(user, sc).matchAll(/\[(P\d+)\]/g)].map((x) => x[1]);
    expect(new Set(cited("synth_common_one_source"))).toEqual(new Set(["P1", "P2"])); // both Lovelace
    expect(new Set(cited("synth_single_many_sources"))).toEqual(new Set(["P1", "P3"])); // two sources
    expect(cited("synth_uncovered_source").every((x) => x === "P2" || x === "P1")).toBe(true);
    expect(mockAnswer(user, "synth_unknown_heading")).toContain("## Methodology notes");
    expect(mockAnswer(user, "synth_interp_untagged")).toMatch(/Interpretation \(AI\)\n[^\n]*\.\n$/);
    expect(mockAnswer(user, "synth_interp_in_findings")).toContain("[AI]");
    expect(mockAnswer(user, "synth_cutoff_mid_heading").endsWith("## Differences and confl")).toBe(true);
    expect(mockAnswer(user, "synth_long_all_sections")).toContain("## Further reading");
  });
});
