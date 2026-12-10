import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StoredStatement } from "../lib/ai/conversation";
import { BUCKET_LABEL, CLASS_LABEL, CLASS_WORD, DESCRIPTOR } from "../lib/ai/grounding/class";
import { CHECK_TEXT } from "../lib/ai/grounding/checks";
import { anyChange, CHANGE_NOTE, changeStates, chipChecks, countsLine, DISCLAIMER, groundingCounts, groupTag, TAG_TEXT, TAG_TITLE } from "../lib/ai/grounding/display";
import { fingerprint } from "../lib/ai/grounding/fingerprint";
import { SYSTEM_PROMPT } from "../lib/ai/prompt";

/** Phase C4: wording, counts and change states (AC7, AC8, AC10, AC11). */

const st = (over: Partial<StoredStatement>): StoredStatement => ({ from: 0, to: 1, cls: "cited", markers: ["P1"], sentences: 1, ...over });

describe("counts line (plan 8.4)", () => {
  it("counts statements by class, and the fact flag and the checks separately", () => {
    const c = groundingCounts([
      st({}),
      st({ cls: "cited_group", sentences: 3 }),
      st({ cls: "interpretation", markers: [], mayStateFact: true }),
      st({ cls: "uncited", markers: [], mayStateFact: true }),
      st({ cls: "uncited", markers: [] }),
      st({ checks: [{ code: "quote_not_found", text: "a b c d" }, { code: "figure_in_cited", text: "5" }, { code: "figure_not_found", text: "9" }] }),
    ]);
    expect(c).toEqual({ cited: 2, grouped: 1, interpretation: 1, uncited: 2, mayStateFact: 2, notFound: 2 });
    expect(c.cited + c.grouped + c.interpretation + c.uncited).toBe(6);
    expect(countsLine(c)).toBe("2 cited · 1 grouped · 1 AI interpretation · 2 uncited — 2 may state a fact, 2 quotation or number not found");
    expect(countsLine(groundingCounts([st({})]))).toBe("1 cited · 0 grouped · 0 AI interpretation · 0 uncited");
  });
  it("only the three non-reassuring results become chips", () => {
    const s = st({ checks: [{ code: "quote_in_cited", text: "x" }, { code: "quote_in_other", text: "y" }, { code: "figure_in_cited", text: "1" }, { code: "figure_not_found", text: "2" }] });
    expect(chipChecks(s).map((c) => c.code)).toEqual(["quote_in_other", "figure_not_found"]);
  });
  it("group wording says 'follows N sentences', never 'covers'", () => {
    expect(groupTag(3)).toBe("follows 3 sentences");
  });
});

describe("change states (plan 6.3, AC7): separate, and unknown when it cannot be told", () => {
  const ev = { excerpt: "The quoted excerpt.", notes: "A margin note.", type: "quotation" as const };
  it("unchanged / changed / unknown for each part independently", () => {
    const c = { fieldFp: fingerprint(ev.excerpt), sourceTitle: "T", fileHash: "h1", cls: "source_quotation" as const };
    expect(changeStates(c, { evidence: ev, sourceTitle: "T", fileHash: "h1" })).toEqual({ content: "unchanged", details: "unchanged", pdf: "unchanged" });
    expect(changeStates(c, { evidence: { ...ev, excerpt: "Edited excerpt." }, sourceTitle: "T2", fileHash: "h2" })).toEqual({ content: "changed", details: "changed", pdf: "changed" });
    expect(changeStates(c, { evidence: { ...ev, notes: "changed note only" }, sourceTitle: "T" }).content).toBe("unchanged"); // the cited field is the excerpt
    expect(changeStates({}, { evidence: ev })).toEqual({ content: "unknown", details: "unknown", pdf: "unknown" }); // an M4-B record has no fingerprints
    expect(changeStates(c, {}).content).toBe("unknown");
  });
  it("a reformatted field with the same words is not a change", () => {
    const c = { fieldFp: fingerprint("The  quoted\nexcerpt.") };
    expect(changeStates(c, { evidence: ev }).content).toBe("unchanged");
  });
  it("anyChange", () => {
    expect(anyChange({ content: "unknown", details: "unchanged", pdf: "unknown" })).toBe(false);
    expect(anyChange({ content: "unknown", details: "changed", pdf: "unknown" })).toBe(true);
  });
});

describe("language guard (R4, AC11)", () => {
  const FORBIDDEN = /verified|fact-checked|accurate|\bcorrect\b|confirmed|\bsupported\b|\bsupports\b|\bproves?\b/i;
  const strings = [
    ...Object.values(CHECK_TEXT),
    ...Object.values(DESCRIPTOR),
    ...Object.values(BUCKET_LABEL),
    ...Object.values(CLASS_LABEL),
    ...Object.values(CLASS_WORD),
    ...Object.values(TAG_TEXT),
    ...Object.values(TAG_TITLE),
    ...Object.values(CHANGE_NOTE),
    groupTag(2),
    countsLine(groundingCounts([st({})])),
    SYSTEM_PROMPT,
  ];
  it("no user-visible grounding string claims correctness or support", () => {
    for (const s of strings) expect(s, s).not.toMatch(FORBIDDEN);
  });
  it("the disclaimer is the only sentence that uses 'correct' or 'supports', and it is negated", () => {
    expect(DISCLAIMER).toBe("Matching text or numbers does not show that a statement is correct or that a passage supports it.");
    expect(DISCLAIMER).toMatch(/does not show/);
  });
  it("the grounding components contain none of the forbidden words in their text (the old chip text is gone)", () => {
    for (const f of ["components/research/ai/AnswerView.tsx", "components/research/ai/EvidenceCard.tsx", "components/research/ai/ContextReport.tsx"]) {
      const src = readFileSync(f, "utf8")
        .split("\n")
        .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*") && !l.trim().startsWith("/*"))
        .join("\n");
      expect(src, f).not.toMatch(/unverified|fact-checked|\bverified\b|accurate|confirmed/i);
    }
  });
  it("the check table has exactly five rows", () => {
    expect(Object.keys(CHECK_TEXT)).toHaveLength(5);
  });
});

import { refState, STATE_NOTE, type ChatLibrary } from "../components/research/ai/citation-view";
import { src, T0 } from "./helpers";

describe("display states at open time (plan 8.6)", () => {
  const lib = (pageCount: number, filesReady = true): ChatLibrary => ({
    sources: [src("S1")],
    evidence: [],
    files: [{ id: "f1", sourceId: "S1", filename: "a.pdf", size: 1, hash: "h", pageCount, importedAt: T0, extraction: { status: "done", updatedAt: T0 } }],
    filesReady,
    documentExists: () => true,
  });
  it("a cited PDF page beyond the file's current length is reported, never redirected", () => {
    expect(refState({ sourceId: "S1", fileId: "f1", page: 5 }, lib(3))).toBe("page-out-of-range");
    expect(STATE_NOTE["page-out-of-range"]).toBe("page no longer in the PDF");
    expect(refState({ sourceId: "S1", fileId: "f1", page: 3 }, lib(3))).toBe("ok");
    expect(refState({ sourceId: "S1", fileId: "f1", page: 5 }, lib(3, false))).toBe("ok"); // not judged while the PDF library is loading
  });
});
