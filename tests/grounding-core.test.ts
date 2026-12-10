import { describe, expect, it } from "vitest";
import { BUCKET, CLASS_WORD, coherentClass, defaultClass, DESCRIPTOR, evidenceExcerptClass, isPassageClass, KIND_CLASSES } from "../lib/ai/grounding/class";
import { CHECK_TEXT, CHIP_CODES, checkStatement, hasCheckableQuote, looksLikeFact, quoteFragments, quotedSpans } from "../lib/ai/grounding/checks";
import { cyrb53, fingerprint } from "../lib/ai/grounding/fingerprint";
import { foldedIncludes, normalizeText, numberTokens } from "../lib/ai/grounding/normalise";
import { estimateTokens } from "../lib/ai/budget";
import { formatPassage, formatUserMessage, PROMPT_VERSION, retrievalNoteText, SYSTEM_PROMPT } from "../lib/ai/prompt";
import type { PassageKind } from "../lib/ai/types";

/** Phase C1: the pure grounding modules. AC3, AC4, AC6 (pure part), AC11 (language), AC15. */

describe("passage classes (R2, R3, AC6)", () => {
  it("a class can only be accepted for a coherent kind; otherwise it falls back to the kind's weakest default, never upgrading", () => {
    expect(coherentClass("note", "source_quotation")).toBe("user_note");
    expect(coherentClass("draft", "source_quotation")).toBe("user_draft");
    expect(coherentClass("selection", "pdf_text")).toBe("user_selection");
    expect(coherentClass("pdf", "user_note")).toBe("pdf_text");
    expect(coherentClass("source", "captured_statistic")).toBe("source_details");
    expect(coherentClass("evidence", "user_note")).toBe("evidence_unclassified");
    expect(coherentClass("evidence", undefined)).toBe("evidence_unclassified");
    expect(coherentClass("evidence", 42)).toBe("evidence_unclassified");
    expect(coherentClass("evidence", "source_quotation")).toBe("source_quotation");
    expect(coherentClass("evidence", "user_paraphrase")).toBe("user_paraphrase");
  });
  it("no kind/class combination yields a more trusted class than the table allows (exhaustive)", () => {
    const kinds = Object.keys(KIND_CLASSES) as PassageKind[];
    const all = Object.values(KIND_CLASSES).flat();
    for (const k of kinds) for (const c of all) expect(KIND_CLASSES[k]).toContain(coherentClass(k, c));
    // Only an `evidence` passage can ever be a source quotation.
    for (const k of kinds.filter((x) => x !== "evidence")) for (const c of all) expect(coherentClass(k, c)).not.toBe("source_quotation");
  });
  it("Evidence.type = note is the user's note (kind note), paraphrase is the user's paraphrase, neither is research (R3)", () => {
    expect(evidenceExcerptClass("note")).toEqual({ kind: "note", cls: "user_note" });
    expect(evidenceExcerptClass("paraphrase")).toEqual({ kind: "evidence", cls: "user_paraphrase" });
    expect(evidenceExcerptClass("quotation")).toEqual({ kind: "evidence", cls: "source_quotation" });
    expect(evidenceExcerptClass("finding").cls).toBe("captured_finding");
    expect(evidenceExcerptClass("statistic").cls).toBe("captured_statistic");
    expect(BUCKET.user_note).toBe("yours");
    expect(BUCKET.user_paraphrase).toBe("yours");
    expect(BUCKET.source_quotation).toBe("source");
    expect(DESCRIPTOR[BUCKET.user_note]).toContain("your own words, not source text");
  });
  it("every class has a prompt word and is recognised", () => {
    for (const c of Object.values(KIND_CLASSES).flat()) {
      expect(CLASS_WORD[c]).toBeTruthy();
      expect(isPassageClass(c)).toBe(true);
    }
    expect(isPassageClass("verified_quotation")).toBe(false);
    expect(defaultClass("evidence")).toBe("evidence_unclassified");
  });
});

describe("normalisation and fingerprints (R5, F3)", () => {
  it("normalises quotes, dashes, spaces, ligatures and line-end hyphens", () => {
    expect(normalizeText("“The ﬁrst  result—was inter- national”")).toBe('"the first result-was international"');
    expect(foldedIncludes("It was the first-ever result.", "first-ever")).toBe(true);
  });
  it("number tokens: separators, percent forms, whole numbers, ordinals", () => {
    expect(numberTokens("1,200 people and 12.4% or 12.4 percent, not 120 or the 3rd")).toEqual(["1200", "12.4%", "12.4%", "120"]);
    expect(numberTokens("a rate of .5")).toEqual([".5"]);
  });
  it("cyrb53 is a 53-bit hash: the value is an integer below 2^53 and stable", () => {
    for (const s of ["", "a", "attention is all you need", "x".repeat(5000)]) {
      const h = cyrb53(s);
      expect(Number.isInteger(h)).toBe(true);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(2 ** 53);
      expect(cyrb53(s)).toBe(h);
    }
    expect(cyrb53("a")).not.toBe(cyrb53("b"));
  });
  it("fingerprints ignore whitespace, case, ligature and quote styles, and change with the words", () => {
    const base = fingerprint('The "ﬁrst" result was large.');
    expect(fingerprint("The “first”   result\nwas LARGE.")).toBe(base);
    expect(fingerprint('The "first" result was larger.')).not.toBe(base);
    expect(base).toMatch(/^[0-9a-f]+$/);
  });
});

const P = (marker: string, text: string, label = "Lee (2020), p. 4") => ({ marker, text, label });

describe("quotation check (V5, AC3)", () => {
  const cited = [P("P1", "The treatment was effective in most patients, and the trial was stopped early for benefit.")];
  const others = [P("P2", "Funding was provided by a national research council and the sponsors had no role in design.")];
  const codes = (t: string) => checkStatement(t, cited, others).map((c) => c.code);

  it("verbatim, with permitted formatting differences, is found in the cited passage", () => {
    expect(codes('The authors wrote "The treatment was effective in most patients" [P1].')).toEqual(["quote_in_cited"]);
    expect(codes("They wrote “THE TREATMENT was  effective in most patients”.")).toEqual(["quote_in_cited"]);
    expect(codes('They wrote "the trial was stopped early for benefit."')).toEqual(["quote_in_cited"]);
  });
  it("an ellipsis or a bracketed insertion splits the quotation into checked fragments", () => {
    expect(codes('"The treatment was effective in most patients … trial was stopped early for benefit"')).toEqual(["quote_in_cited", "quote_in_cited"]);
    // A bracketed insertion splits the quotation; only fragments of four or more words are checked (a documented limit: a short
    // fragment next to an insertion is not checked), and a long fragment with an altered word still fails.
    expect(codes('"The treatment was effective in [the] most patients"')).toEqual(["quote_in_cited"]);
    expect(codes('"The treatment was very effective in [the] most patients"')).toEqual(["quote_not_found"]);
  });
  it("ANY altered or reordered word fails", () => {
    expect(codes('"The treatment was effective in many patients"')).toEqual(["quote_not_found"]);
    expect(codes('"The treatment was highly effective in most patients"')).toEqual(["quote_not_found"]);
    expect(codes('"effective was the treatment in most patients"')).toEqual(["quote_not_found"]);
  });
  it("a quotation found only in another sent passage is reported as such", () => {
    expect(codes('"Funding was provided by a national research council"')).toEqual(["quote_in_other"]);
    expect(checkStatement('"Funding was provided by a national research council"', cited, others)[0].marker).toBe("P2");
  });
  it("a quotation of fewer than four words is not checked", () => {
    expect(codes('The "treatment was effective" result.')).toEqual([]);
    expect(hasCheckableQuote('the "treatment was effective" result')).toBe(false);
    expect(hasCheckableQuote('the "treatment was effective in most" result')).toBe(true);
  });
  it("quoted spans: straight, curly, unbalanced ignored", () => {
    expect(quotedSpans('a "b c" d “e f” g "h').map((q) => q.inner)).toEqual(["b c", "e f"]);
    expect(quoteFragments("one two three four … five six seven eight")).toHaveLength(2);
  });
});

describe("number check (V6, AC4)", () => {
  const cited = [P("P1", "Of 1,200 patients, 12.4% improved and the mean dose was 30 mg over 6 weeks.", "Lee (2020), p. 4")];
  const codes = (t: string) => checkStatement(t, cited, []).map((c) => `${c.code}:${c.text}`);
  it("formatting variants of a present number are found", () => {
    expect(codes("1200 patients took part.")).toEqual(["figure_in_cited:1200"]);
    expect(codes("12.4 percent improved.")).toEqual(["figure_in_cited:12.4%"]);
    expect(codes("The mean dose was 30 mg.")).toEqual(["figure_in_cited:30"]);
  });
  it("absent, rounded and look-alike numbers are not found (token boundary)", () => {
    expect(codes("About 12% improved.")).toEqual(["figure_not_found:12%"]);
    expect(codes("The dose was 300 mg.")).toEqual(["figure_not_found:300"]);
    expect(codes("It lasted 60 weeks.")).toEqual(["figure_not_found:60"]);
    expect(codes("12.4 improved.")).toEqual(["figure_not_found:12.4"]);
  });
  it("a year in the passage label, ordinals and list markers are not figures", () => {
    expect(codes("As reported in 2020, 30 mg was used.")).toEqual(["figure_in_cited:2020", "figure_in_cited:30"]);
    expect(codes("The 3rd group improved.")).toEqual([]);
    expect(codes("1. The group improved.")).toEqual([]);
  });
  it("digits inside a quotation that was found are part of the quotation, not a separate figure", () => {
    const c = checkStatement('The paper says "Of 1,200 patients, 12.4% improved and the mean dose was 30 mg".', cited, []);
    expect(c.map((x) => x.code)).toEqual(["quote_in_cited"]);
  });
  it("a figure that is only in a passage that was not cited is not found", () => {
    expect(checkStatement("About 77 were excluded.", cited, [P("P2", "77 were excluded")]).map((c) => c.code)).toEqual(["figure_not_found"]);
  });
});

describe("the fact flag heuristic (looksLikeFact)", () => {
  const yes = ["The authors found that most improved.", "It rose by 34%.", 'The paper says "the programme was widely adopted in schools".', "According to the survey, people agree.", "Participants preferred it.", "Lee (2020) agreed.", "See p. 12 for details."];
  const no = ["This is a useful framing.", "The passages do not contain the 2019 figure.", "That does not establish a causal link.", "Taken together, the picture is mixed.", "1. Overview"];
  it.each(yes)("flags %s", (t) => expect(looksLikeFact(t)).toBe(true));
  it.each(no)("does not flag %s", (t) => expect(looksLikeFact(t)).toBe(false));
});

describe("check wording (R4, AC11)", () => {
  it("there are exactly five codes and five strings, and the required strings are exact", () => {
    expect(Object.keys(CHECK_TEXT)).toHaveLength(5);
    expect(new Set(Object.values(CHECK_TEXT)).size).toBe(5);
    expect(CHECK_TEXT.quote_in_cited).toBe("Quotation found word-for-word.");
    expect(CHECK_TEXT.quote_not_found).toBe("Quotation not found in sent text.");
    expect(CHECK_TEXT.figure_in_cited).toBe("Number found in cited passage.");
    expect(CHECK_TEXT.figure_not_found).toBe("Number not found in cited passage.");
    expect([...CHIP_CODES].sort()).toEqual(["figure_not_found", "quote_in_other", "quote_not_found"]);
  });
  it("no check or descriptor string claims correctness or support", () => {
    const forbidden = /verified|fact-checked|accurate|\bcorrect\b|confirmed|supported|supports|proof|proves/i;
    for (const t of [...Object.values(CHECK_TEXT), ...Object.values(DESCRIPTOR)]) expect(t).not.toMatch(forbidden);
  });
});

describe("prompt v2 (C-D5, AC15)", () => {
  it("is version 2 and the draft grew by no more than the +220 estimated-token guard over v1", () => {
    expect(PROMPT_VERSION).toBe(2);
    const v1Tokens = 339; // estimateTokens of the M4-B prompt (1,029 characters), measured at planning time
    expect(estimateTokens(SYSTEM_PROMPT) - v1Tokens).toBeLessThanOrEqual(220);
  });
  it("contains the rules the plan requires and never asks for authors, years or pages", () => {
    for (const rule of ["One marker per sentence", "[AI]", "straight double quotes", "never say a source states them", "never say the library lacks it", "Never write authors, years, titles, page numbers"]) expect(SYSTEM_PROMPT).toContain(rule);
    expect(SYSTEM_PROMPT).not.toMatch(/verified|supported by/i);
  });
  it("passage headings name the class; a missing class falls back to the weakest for the kind", () => {
    expect(formatPassage({ marker: "P1", kind: "evidence", cls: "source_quotation", label: "L", text: "t" })).toBe("[P1] (source quotation) L\nt");
    expect(formatPassage({ marker: "P2", kind: "note", cls: "user_note", label: "L", text: "t" })).toContain("(your note)");
    expect(formatPassage({ marker: "P3", kind: "evidence", label: "L", text: "t" })).toContain("(evidence record)");
    expect(formatPassage({ marker: "P4", kind: "pdf", label: "L", text: "t" })).toContain("(PDF text)");
  });
  it("the retrieval note is counts and fixed words only", () => {
    expect(retrievalNoteText(undefined)).toBe("");
    expect(retrievalNoteText({ noResearchMatched: true, omitted: 3, pdfsWithoutText: 1 })).toBe("No source, evidence or PDF passage matched this question. 3 more matching passages were not included. 1 PDF of this project had no extractable text.");
    const msg = formatUserMessage([], [], "Why?", { noResearchMatched: true });
    expect(msg).toContain("RETRIEVAL NOTE");
    expect(formatUserMessage([], [], "Why?")).not.toContain("RETRIEVAL NOTE");
  });
});
