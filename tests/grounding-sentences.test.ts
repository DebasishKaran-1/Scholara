import { describe, expect, it } from "vitest";
import { groupMarkers, segmentAnswer, type Segment } from "../lib/ai/grounding/sentences";

/** Plan 5.1, 5.1.1, 5.1.2 and AC5, AC5b, AC5c. Markers are written inline in the test strings and removed, as in a real answer. */

function prep(src: string) {
  let text = "";
  const marks: { at: number; marker: string }[] = [];
  for (const part of src.split(/(\[(?:P\d+|AI)\])/)) {
    const m = /^\[(P\d+|AI)\]$/.exec(part);
    if (m) marks.push({ at: text.length, marker: m[1] });
    else text += part;
  }
  return { text, marks, groups: groupMarkers(text, marks) };
}
const seg = (src: string, final = true): { text: string; segs: Segment[] } => {
  const { text, groups } = prep(src);
  return { text, segs: segmentAnswer(text, groups, final) };
};
const summary = (src: string) => seg(src).segs.map((s) => `${s.cls}${s.sentences > 1 ? `(${s.sentences})` : ""}${s.markers.length ? `:${s.markers.join("+")}` : ""}${s.mayStateFact ? "!" : ""}`);

describe("statements and classes (plan 5.1, 5.2)", () => {
  it("a single cited sentence is `cited`; the statement includes the punctuation", () => {
    const { text, segs } = seg("Attention is enough [P1].");
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({ cls: "cited", sentences: 1, markers: ["P1"], mayStateFact: false });
    expect(text.slice(segs[0].from, segs[0].to)).toBe("Attention is enough .");
  });
  it("a marker group [P2][P5] is one statement with two markers", () => {
    expect(summary("Both papers agree [P2][P5].")).toEqual(["cited:P2+P5"]);
  });
  it("a marker after three sentences of one paragraph is ONE grouped citation of 3 sentences, never three cited sentences", () => {
    const r = seg("The cohort was small. Dropout was high. The effect was modest [P1].");
    expect(r.segs).toHaveLength(1);
    expect(r.segs[0]).toMatchObject({ cls: "cited_group", sentences: 3 });
  });
  it("a paragraph break stops absorption", () => {
    expect(summary("First point is stated here.\n\nSecond point is cited [P1].")).toEqual(["uncited", "cited:P1"]);
  });
  it("[AI] makes an interpretation, with or without a passage; precedence over [P#]", () => {
    expect(summary("This suggests the effect generalises [AI].")).toEqual(["interpretation"]);
    expect(summary("This suggests the effect generalises [P1][AI].")).toEqual(["interpretation:P1"]);
  });
  it("an uncited sentence is `uncited`, never interpretation", () => {
    for (const s of seg("This is a useful framing. A second remark follows.").segs) expect(s.cls).toBe("uncited");
  });
  it("exactly one primary class per statement (property)", () => {
    const answers = [
      "One [P1]. Two. Three [P2][AI]. Four.",
      "Alpha is here.\nBeta is cited [P3].\n\nGamma suggests [AI].",
      "No markers at all in this answer. Not even one.",
    ];
    for (const a of answers) for (const s of seg(a).segs) expect(["cited", "cited_group", "interpretation", "uncited"]).toContain(s.cls);
  });
});

describe("the fact flag is independent of the class (F1, AC5)", () => {
  it("uncited + number → flag; uncited plain → no flag", () => {
    expect(summary("The authors found that 34% improved.")).toEqual(["uncited!"]);
    expect(summary("This is a useful framing.")).toEqual(["uncited"]);
  });
  it("[AI]-only with a bare number is interpretation AND flagged; without factual content it is not", () => {
    expect(summary("This suggests a 20% rise [AI].")).toEqual(["interpretation!"]);
    expect(summary("This suggests the effect generalises [AI].")).toEqual(["interpretation"]);
  });
  it("[P1][AI] with a number is never flagged (its numbers are checked against the cited passage instead)", () => {
    expect(summary("This suggests a 20% rise [P1][AI].")).toEqual(["interpretation:P1"]);
  });
  it("cited and cited_group statements are never flagged", () => {
    expect(summary("34% improved [P1].")).toEqual(["cited:P1"]);
    expect(summary("It was small. 34% improved [P1].")).toEqual(["cited_group(2):P1"]);
  });
  it("a reporting phrase or a quotation triggers it; insufficiency wording does not", () => {
    expect(summary("According to the survey results people agree.")).toEqual(["uncited!"]);
    expect(summary('The report said "the programme was widely adopted in schools".')).toEqual(["uncited!"]);
    expect(summary("The passages do not contain the 2019 figure.")).toEqual(["uncited"]);
  });
  it("class counts sum to the number of statements; the flag count is separate and may include interpretations", () => {
    const segs = seg("One cited [P1]. Two is plain. Three says 12% grew. Four suggests 5 more [AI].").segs;
    expect(summary("One cited [P1]. Two is plain. Three says 12% grew. Four suggests 5 more [AI].")).toEqual(["cited:P1", "interpretation(3)!"]);
    const byClass = { cited: 0, cited_group: 0, interpretation: 0, uncited: 0 };
    for (const x of segs) byClass[x.cls]++;
    expect(Object.values(byClass).reduce((a, b) => a + b, 0)).toBe(segs.length);
    expect(segs.filter((x) => x.mayStateFact)).toHaveLength(1);
    expect(segs.filter((x) => x.mayStateFact)[0].cls).toBe("interpretation");
  });
});

describe("ambiguous missing-marker boundary (F4, AC5b: negative)", () => {
  const S = "The cohort had 120 participants [P1]. Dropout was high. The mean age was 41 [P2].";
  it("the uncited sentence between two cited ones is absorbed into the second statement as a GROUP of 2 sentences", () => {
    const { text, segs } = seg(S);
    expect(segs.map((s) => [s.cls, s.sentences, s.markers.join("+")])).toEqual([
      ["cited", 1, "P1"],
      ["cited_group", 2, "P2"],
    ]);
    // The middle sentence is never its own statement, never individually cited, never individually flagged.
    expect(segs.some((s) => text.slice(s.from, s.to).trim().startsWith("Dropout") && s.sentences === 1)).toBe(false);
    expect(segs.every((s) => s.cls !== "uncited")).toBe(true);
    expect(segs.every((s) => !s.mayStateFact)).toBe(true);
  });
  it("variants", () => {
    expect(summary("Dropout was high. The cohort had 120 participants [P1]. Another remark follows here.")).toEqual(["cited_group(2):P1", "uncited"]);
    expect(summary("The cohort had 120 participants [P1]. Dropout was high.\n\nThe mean age was 41 [P2].")).toEqual(["cited:P1", "uncited", "cited:P2"]);
    expect(summary("The cohort had 120 participants [P1].\n\nDropout was high. The mean age was 41 [P2].")).toEqual(["cited:P1", "cited_group(2):P2"]);
    expect(summary("The cohort had 120 participants [P1]. Dropout was high. The mean age was 41.")).toEqual(["cited:P1", "uncited", "uncited!"]);
  });
});

describe("sentence terminators and closing delimiters (F5, AC5c)", () => {
  const one = (src: string) => {
    const r = seg(src);
    expect(r.segs).toHaveLength(1);
    expect(r.segs[0]).toMatchObject({ cls: "cited", sentences: 1 });
    return r;
  };
  it("(1) period + straight closing quotation mark; the marker attaches after the quotation", () => {
    const { text, segs } = one('The authors concluded, "The treatment was effective." [P1]');
    expect(text.slice(segs[0].from, segs[0].to)).toBe('The authors concluded, "The treatment was effective."');
    expect(segs[0].markers).toEqual(["P1"]);
  });
  it("(2) period + curly closing quotation mark", () => {
    const { text, segs } = one("The authors concluded, “The treatment was effective.” [P1]");
    expect(text.slice(segs[0].from, segs[0].to).endsWith("effective.”")).toBe(true);
  });
  it("(3) ! and ? followed by closing quotation marks", () => {
    one('He asked, "Is it effective?" [P1]');
    one("He cried, “What a result!” [P1]");
    one('He asked, "Is it effective?!" [P1]');
  });
  it("(4) sentence punctuation followed by ) or ], with and without the opener", () => {
    one("The result was statistically significant.) [P2]");
    one("(The result was statistically significant.) [P2]");
    one("The evidence supports this conclusion.] [P3]");
    one("[The evidence supports this conclusion.] [P3]");
  });
  it("(5) multiple closing delimiters in any combination, up to four", () => {
    one('The effect is shown (see "Table 2.") [P1]');
    one("The effect is shown (see “Table 2.”) [P1]");
    one('It was said that (they "agreed.")] [P1]');
    one("He wondered (“was it real?”) [P1]");
    one('The effect held {see "Table 2."} [P1]');
    const r = seg('First thing said (see "Table 2.")]) Second thing said [P1].');
    expect(r.segs.map((s) => s.sentences)).toEqual([2]);
  });
  it("(6) a marker immediately after the closers: no space, one space, a tab; a marker before the period is absorbed", () => {
    expect(one('He said, "It is true."[P1]').segs[0].markers).toEqual(["P1"]);
    expect(one('He said, "It is true."\t[P1]').segs[0].markers).toEqual(["P1"]);
    const { text, segs } = one("The treatment was effective [P1].");
    expect(text.slice(segs[0].from, segs[0].to)).toBe("The treatment was effective .");
  });
  it("(6b) a marker after a line break is NOT attached to the previous paragraph: a chip, no statement", () => {
    const r = seg("The treatment was effective.\n[P1] Next point.");
    expect(r.segs.every((s) => s.markers.length === 0)).toBe(true);
  });
  it("(7) negatives: decimals, abbreviations, initials, ellipses, list markers are not boundaries", () => {
    one("The mean age was 41.5 years (SD 3.2) [P1].");
    one("A rate of .5 was seen and v2.1 was used and 3.2.1 too [P1].");
    one("Smith et al. found a 12% rise [P1].");
    one("This holds e.g. for adults and i.e. for most vs. few [P1].");
    one("See Fig. 2 and Eq. 3 and approx. 5 cases [P1].");
    one("Dr. Lee and Prof. Kim agreed [P1].");
    one("J. R. R. Tolkien wrote it [P1].");
    one("He paused... then continued speaking [P1].");
    one("He paused… and continued speaking [P1].");
    one("The omission [...] was marked [P1].");
    const list = seg("1. Methods were used [P1].");
    expect(list.segs).toHaveLength(1);
    // Ellipsis followed by an uppercase word: still no boundary (documented: such a sentence merges with the next).
    expect(seg("He paused... Then left [P1].").segs[0].sentences).toBe(1);
  });
  it("(8) punctuation inside a quotation does not end the surrounding sentence", () => {
    one('She wrote "It worked. It was fast," and left [P1].');
    one('"Is it effective?" he asked [P1].');
    expect(seg('He said "Stop." Then left.').segs.map((s) => s.cls)).toEqual(["uncited", "uncited"]);
    // an unclosed parenthesis keeps the punctuation inside it from ending the sentence
    one("The trend (see Fig. 2. The rise is clear.) held [P1].");
    // the quote-agnostic fallback: one stray quotation mark does not swallow the paragraph
    const stray = seg('He said "never again. Second sentence is here. Third sentence is here.').segs;
    expect(stray.length).toBeGreaterThanOrEqual(2);
  });
  it("documented directional errors (limits, not bugs)", () => {
    // Under-split: a LISTED abbreviation that really ends a sentence leaves two sentences in one statement.
    expect(seg("This was noted by Smith et al. The next point follows.").segs.map((x) => [x.cls, x.sentences])).toEqual([["uncited", 1]].concat([]));
    // Over-split: an UNLISTED abbreviation before an uppercase word is read as a sentence end.
    expect(seg("He quoted Martin Luther King Jr. Then he spoke at length.").segs).toHaveLength(2);
    // Neither error changes citation validity: the marker still attaches and the statement is still cited.
    expect(seg("This was noted by Smith et al. The next point follows [P1].").segs.map((x) => [x.cls, x.markers.join("")])).toEqual([["cited", "P1"]]);
  });
  it("streaming at every offset agrees with segmenting the finished text; nothing throws", () => {
    const answers = [
      'The authors concluded, "The treatment was effective." [P1] It was small. The mean age was 41.5 [P2][AI]. Smith et al. agreed (see "Table 2.") [P3].\n\nA closing remark. J. R. R. Tolkien wrote it [P1].',
      "He paused... Then left [P1]. 1. Methods were used. See Fig. 2.) [P2] Done",
      '"Is it effective?" he asked. A stray " quote here. More text follows [P1]. Last bit.',
    ];
    for (const src of answers) {
      const { text, marks } = prep(src);
      const full = segmentAnswer(text, groupMarkers(text, marks), true);
      for (let n = 0; n <= text.length; n++) {
        for (const slack of [0, 1]) {
          const part = text.slice(0, n);
          const m = marks.filter((x) => x.at + slack <= n);
          const partial = segmentAnswer(part, groupMarkers(part, m), false).filter((s) => s.closed);
          expect(partial, `${src.slice(0, 30)}… at ${n}`).toEqual(full.slice(0, partial.length));
        }
      }
    }
  });
  it("every offset of every statement lies within the text", () => {
    const { text, segs } = seg('He said "Stop." [P1] More. Even more (here.) [AI] End');
    for (const s of segs) {
      expect(s.from).toBeGreaterThanOrEqual(0);
      expect(s.to).toBeLessThanOrEqual(text.length);
      expect(s.from).toBeLessThan(s.to);
    }
  });
});
