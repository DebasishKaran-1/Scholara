import { describe, expect, it } from "vitest";
import { CHECK_TEXT } from "../lib/ai/grounding/checks";
import { DISCLAIMER } from "../lib/ai/grounding/display";
import type { StoredMessage, StoredPassage, StoredSection, StoredStatement } from "../lib/ai/conversation";
import {
  COVERAGE_TEXT,
  COVERAGE_TITLE,
  DIFFERENCES_NOTE,
  NOT_SENT_REASON_TEXT,
  sectionCountsLine,
  sourceCoverage,
  statementSection,
  STRUCTURE_NOTE_TEXT,
  structureNotes,
  synthesisBanner,
  synthesisCounts,
  type StructureNoteCode,
} from "../lib/ai/synthesis/structure";
import type { SectionId, StatementClass } from "../lib/ai/types";

/** M4-D S4: derived structure notes, section of a statement, coverage, counts and wording. Pure. */

type St = { from: number; cls?: StatementClass; markers?: string[] };
interface Fixture {
  /** Source id of each sent passage P1..Pn; null = a passage with no source id. */
  sent: (string | null)[];
  sections: [SectionId, number][];
  statements: St[];
  selected?: string[];
  note?: { sourcesWithoutText?: number; sourcesOmittedForBudget?: number };
}

const passage = (i: number, sourceId: string | null): StoredPassage => ({ marker: `P${i + 1}`, kind: "evidence", cls: "captured_finding", label: `L${i + 1}`, ref: sourceId === null ? {} : { sourceId }, quote: "q" });
function mk(f: Fixture): StoredMessage {
  const sections: StoredSection[] = f.sections.map(([id, at]) => ({ id, title: id === "other" ? "Other" : id, at }));
  const statements: StoredStatement[] = f.statements.map((s) => ({ from: s.from, to: s.from + 5, cls: s.cls ?? (s.markers?.length ? "cited" : "uncited"), markers: s.markers ?? [], sentences: 1 }));
  const sent = f.sent.map((s, i) => passage(i, s));
  return {
    id: "m", role: "assistant", text: "x".repeat(400), citations: [], statements, sections, status: "complete", createdAt: 1,
    ...(f.selected ? { synthesis: { v: 1 as const, sourceIds: f.selected } } : {}),
    context: { passages: sent.length, omitted: 0, report: { scope: "project", sent, omitted: 0, anchors: 0, historyTurns: 0, selectionShortened: false, emptyDocument: false, researchMatched: true, pdfLibrary: "ready", estimatedInputTokens: 1, skipped: { pdfsWithoutText: 0, pdfsOfDeletedSources: 0, evidenceOfMissingSources: 0, deletedSources: 0, pdfsNotSearched: 0, outsideProject: { sources: 0, evidence: 0, files: 0 }, duplicates: 0 }, ...(f.note ? { retrievalNote: f.note } : {}) } },
  } as StoredMessage;
}
const codes = (m: StoredMessage) => structureNotes(m).map((n) => n.code);

describe("statementSection", () => {
  const secs: StoredSection[] = [{ id: "common", title: "C", at: 0 }, { id: "gaps", title: "G", at: 50 }];
  it("is the last section starting at or before the statement", () => {
    expect(statementSection(secs, 0)?.id).toBe("common");
    expect(statementSection(secs, 49)?.id).toBe("common");
    expect(statementSection(secs, 50)?.id).toBe("gaps");
    expect(statementSection(secs, 999)?.id).toBe("gaps");
    expect(statementSection([{ id: "common", title: "C", at: 10 }], 5)).toBeUndefined();
    expect(statementSection(undefined, 5)).toBeUndefined();
    expect(statementSection([], 5)).toBeUndefined();
  });
});

/** S-AC10: each note appears exactly when its condition holds and never otherwise (table-driven, 34 cases). */
const T: [string, Fixture, StructureNoteCode[]][] = [
  // common_one_source
  ["common, two passages of one source", { sent: ["S1", "S1"], sections: [["common", 0]], statements: [{ from: 0, markers: ["P1", "P2"] }] }, ["common_one_source"]],
  ["common, one passage", { sent: ["S1", "S2"], sections: [["common", 0]], statements: [{ from: 0, markers: ["P1"] }] }, ["common_one_source"]],
  ["common, two sources", { sent: ["S1", "S2"], sections: [["common", 0]], statements: [{ from: 0, markers: ["P1", "P2"] }] }, []],
  ["common, uncited statement", { sent: ["S1", "S2"], sections: [["common", 0]], statements: [{ from: 0 }] }, []],
  ["common, a marker with no source id (suppressed)", { sent: ["S1", null], sections: [["common", 0]], statements: [{ from: 0, markers: ["P1", "P2"] }] }, []],
  ["common, only a no-source passage (suppressed)", { sent: [null, "S2"], sections: [["common", 0]], statements: [{ from: 0, markers: ["P1"] }] }, []],
  ["common_one_source only for the statement that is one source", { sent: ["S1", "S2"], sections: [["common", 0]], statements: [{ from: 0, markers: ["P1"] }, { from: 10, markers: ["P1", "P2"] }] }, ["common_one_source"]],
  ["common, grouped statement of one source", { sent: ["S1", "S1"], sections: [["common", 0]], statements: [{ from: 0, cls: "cited_group", markers: ["P1", "P2"] }] }, ["common_one_source"]],
  // single_many_sources
  ["single, two sources", { sent: ["S1", "S2"], sections: [["single", 0]], statements: [{ from: 0, markers: ["P1", "P2"] }] }, ["single_many_sources"]],
  ["single, one source", { sent: ["S1", "S2"], sections: [["single", 0]], statements: [{ from: 0, markers: ["P1"] }] }, []],
  ["single, two passages of one source", { sent: ["S1", "S1"], sections: [["single", 0]], statements: [{ from: 0, markers: ["P1", "P2"] }] }, []],
  ["single, one unknown source (suppressed)", { sent: ["S1", null], sections: [["single", 0]], statements: [{ from: 0, markers: ["P1", "P2"] }] }, []],
  // differences_one_source
  ["differences, all cited to one source", { sent: ["S1", "S1"], sections: [["differences", 0]], statements: [{ from: 0, markers: ["P1"] }, { from: 10, markers: ["P2"] }] }, ["differences_one_source"]],
  ["differences, two sources", { sent: ["S1", "S2"], sections: [["differences", 0]], statements: [{ from: 0, markers: ["P1"] }, { from: 10, markers: ["P2"] }] }, []],
  ["differences, one cited statement of one source", { sent: ["S1", "S2"], sections: [["differences", 0]], statements: [{ from: 0, markers: ["P1"] }] }, ["differences_one_source"]],
  ["differences, no cited statement", { sent: ["S1", "S2"], sections: [["differences", 0]], statements: [{ from: 0 }] }, []],
  ["differences, one source plus an unknown-source statement (suppressed)", { sent: ["S1", null], sections: [["differences", 0]], statements: [{ from: 0, markers: ["P1"] }, { from: 10, markers: ["P2"] }] }, []],
  ["differences, uncited statement does not count", { sent: ["S1", "S2"], sections: [["differences", 0]], statements: [{ from: 0, markers: ["P1"] }, { from: 10 }] }, ["differences_one_source"]],
  ["differences_one_source is one note for the section", { sent: ["S1"], sections: [["differences", 0]], statements: [{ from: 0, markers: ["P1"] }, { from: 8, markers: ["P1"] }, { from: 16, markers: ["P1"] }] }, ["differences_one_source"]],
  // interpretation_untagged
  ["interpretation section, statement without [AI]", { sent: ["S1"], sections: [["interpretation", 0]], statements: [{ from: 0 }] }, ["interpretation_untagged"]],
  ["interpretation section, cited statement without [AI]", { sent: ["S1"], sections: [["interpretation", 0]], statements: [{ from: 0, markers: ["P1"] }] }, ["interpretation_untagged"]],
  ["interpretation section, tagged", { sent: ["S1"], sections: [["interpretation", 0]], statements: [{ from: 0, cls: "interpretation" }] }, []],
  ["interpretation section, tagged and cited", { sent: ["S1"], sections: [["interpretation", 0]], statements: [{ from: 0, cls: "interpretation", markers: ["P1"] }] }, []],
  ["gaps section, untagged statement", { sent: ["S1"], sections: [["gaps", 0]], statements: [{ from: 0 }] }, []],
  // interpretation_in_findings
  ["[AI] in common", { sent: ["S1", "S2"], sections: [["common", 0]], statements: [{ from: 0, cls: "interpretation", markers: ["P1", "P2"] }] }, ["interpretation_in_findings"]],
  ["[AI] in differences", { sent: ["S1", "S2"], sections: [["differences", 0]], statements: [{ from: 0, cls: "interpretation" }] }, ["interpretation_in_findings"]],
  ["[AI] in single", { sent: ["S1"], sections: [["single", 0]], statements: [{ from: 0, cls: "interpretation", markers: ["P1"] }] }, ["interpretation_in_findings"]],
  ["[AI] in gaps is not among findings", { sent: ["S1"], sections: [["gaps", 0]], statements: [{ from: 0, cls: "interpretation" }] }, []],
  ["[AI] in interpretation is expected", { sent: ["S1"], sections: [["interpretation", 0]], statements: [{ from: 0, cls: "interpretation" }] }, []],
  // unknown_section
  ["an unknown section", { sent: ["S1"], sections: [["other", 0]], statements: [] }, ["unknown_section"]],
  ["two unknown sections", { sent: ["S1"], sections: [["other", 0], ["other", 20]], statements: [] }, ["unknown_section", "unknown_section"]],
  // no headings, no statements, ordering
  ["no sections: an ordinary answer gets no notes", { sent: ["S1", "S1"], sections: [], statements: [{ from: 0, markers: ["P1", "P2"] }] }, []],
  ["a statement before the first heading gets no section note", { sent: ["S1", "S2"], sections: [["common", 20]], statements: [{ from: 0, markers: ["P1"] }] }, []],
  ["statements are placed by offset across sections", { sent: ["S1", "S2"], sections: [["common", 0], ["single", 30]], statements: [{ from: 0, markers: ["P1"] }, { from: 30, markers: ["P1", "P2"] }] }, ["common_one_source", "single_many_sources"]],
  ["a clean synthesis has no notes", { sent: ["S1", "S2"], sections: [["common", 0], ["single", 30], ["gaps", 60], ["interpretation", 80]], statements: [{ from: 0, markers: ["P1", "P2"] }, { from: 30, markers: ["P1"] }, { from: 60 }, { from: 80, cls: "interpretation" }] }, []],
];

describe("S-AC10 structure notes", () => {
  it("has at least 30 cases", () => expect(T.length).toBeGreaterThanOrEqual(30));
  for (const [name, f, want] of T)
    it(name, () => {
      expect(codes(mk(f)).sort()).toEqual([...want].sort());
    });
  it("a note points at its statement and section", () => {
    const m = mk({ sent: ["S1"], sections: [["gaps", 0], ["common", 20]], statements: [{ from: 0 }, { from: 20, markers: ["P1"] }] });
    expect(structureNotes(m)).toEqual([{ code: "common_one_source", statement: 1, section: 1 }]);
  });
  it("is a pure function of the stored message (no input is changed, same result twice)", () => {
    const m = mk(T[0][1]);
    const before = JSON.stringify(m);
    expect(structureNotes(m)).toEqual(structureNotes(m));
    expect(JSON.stringify(m)).toBe(before);
  });
  it("falls back to the citations when the sent report is missing", () => {
    const m = mk({ sent: ["S1", "S1"], sections: [["common", 0]], statements: [{ from: 0, markers: ["P1", "P2"] }] });
    m.context = undefined;
    m.citations = [
      { marker: "P1", kind: "evidence", ref: { sourceId: "S1" }, label: "L", at: 3, quote: "" },
      { marker: "P2", kind: "evidence", ref: { sourceId: "S1" }, label: "L", at: 4, quote: "" },
    ];
    expect(codes(m)).toEqual(["common_one_source"]);
  });
});

/** S-AC11 coverage. */
describe("S-AC11 source coverage", () => {
  it("lists every selected source with correct counts and states", () => {
    const m = mk({ sent: ["S1", "S1", "S2", "S3"], selected: ["S1", "S2", "S3", "S4"], sections: [["common", 0]], statements: [{ from: 0, markers: ["P1", "P3"] }, { from: 10, markers: ["P2"] }], note: { sourcesWithoutText: 1 } });
    expect(sourceCoverage(m)).toEqual([
      { sourceId: "S1", passagesSent: 2, statementsCiting: 2, state: "cited" },
      { sourceId: "S2", passagesSent: 1, statementsCiting: 1, state: "cited" },
      { sourceId: "S3", passagesSent: 1, statementsCiting: 0, state: "sent_not_cited" },
      { sourceId: "S4", passagesSent: 0, statementsCiting: 0, state: "not_sent", reason: "no_text" },
    ]);
  });
  it("'sent, not cited' appears exactly when a sent source has no citing statement", () => {
    const m = mk({ sent: ["S1", "S2"], selected: ["S1", "S2"], sections: [["common", 0]], statements: [{ from: 0, markers: ["P1"] }] });
    expect(sourceCoverage(m).map((c) => c.state)).toEqual(["cited", "sent_not_cited"]);
    const all = mk({ sent: ["S1", "S2"], selected: ["S1", "S2"], sections: [["common", 0]], statements: [{ from: 0, markers: ["P1", "P2"] }] });
    expect(sourceCoverage(all).some((c) => c.state === "sent_not_cited")).toBe(false);
  });
  it("a statement citing two passages of one source counts once for that source", () => {
    const m = mk({ sent: ["S1", "S1"], selected: ["S1", "S2"], sections: [], statements: [{ from: 0, markers: ["P1", "P2"] }] });
    expect(sourceCoverage(m)[0]).toMatchObject({ passagesSent: 2, statementsCiting: 1 });
  });
  it("the reason a source was not sent comes from the stored counts only", () => {
    const base = { sent: ["S1"], selected: ["S1", "S2"], sections: [] as [SectionId, number][], statements: [] as St[] };
    expect(sourceCoverage(mk({ ...base, note: { sourcesOmittedForBudget: 1 } }))[1].reason).toBe("budget");
    expect(sourceCoverage(mk({ ...base, note: { sourcesWithoutText: 1 } }))[1].reason).toBe("no_text");
    expect(sourceCoverage(mk({ ...base, note: { sourcesWithoutText: 1, sourcesOmittedForBudget: 1 } }))[1].reason).toBe("unknown");
    expect(sourceCoverage(mk(base))[1].reason).toBe("unknown");
  });
  it("counts sum to the context report: passages per source add up to the sent passages", () => {
    const m = mk({ sent: ["S1", "S2", "S2", "S3"], selected: ["S1", "S2", "S3", "S4"], sections: [], statements: [] });
    const sum = sourceCoverage(m).reduce((n, c) => n + c.passagesSent, 0);
    expect(sum).toBe(m.context!.report!.sent.length);
    expect(synthesisCounts(m)).toMatchObject({ passages: 4, sources: 3 });
  });
  it("is empty for a message without a synthesis record", () => {
    expect(sourceCoverage(mk({ sent: ["S1"], sections: [], statements: [] }))).toEqual([]);
  });
});

describe("counts", () => {
  it("counts statements per section, and those before the first heading", () => {
    const m = mk({ sent: ["S1", "S2"], sections: [["common", 10], ["gaps", 40]], statements: [{ from: 0 }, { from: 10 }, { from: 20 }, { from: 40 }] });
    const c = synthesisCounts(m);
    expect(c.unsectioned).toBe(1);
    expect(c.bySection.map((s) => s.statements)).toEqual([2, 1]);
    expect(sectionCountsLine(c)).toBe("common: 2 statements · gaps: 1 statement");
  });
});

/** S-AC12: every new string passes the language guard. */
describe("S-AC12 language guard", () => {
  const FORBIDDEN = /verified|fact-checked|accurate|\bcorrect\b|confirmed|\bsupported\b|\bsupports\b|\bproves?\b|conflict detected|contradiction/i;
  const strings = [
    ...Object.values(STRUCTURE_NOTE_TEXT),
    ...Object.values(COVERAGE_TEXT),
    ...Object.values(NOT_SENT_REASON_TEXT),
    DIFFERENCES_NOTE,
    COVERAGE_TITLE,
    synthesisBanner(12, 4),
    synthesisBanner(1, 1),
  ];
  it("no new string claims correctness, support, verification or a detected conflict", () => {
    for (const s of strings) expect(s, s).not.toMatch(FORBIDDEN);
  });
  it("the structure note table has exactly six rows, and the check table still has exactly five", () => {
    expect(Object.keys(STRUCTURE_NOTE_TEXT)).toHaveLength(6);
    expect(Object.keys(CHECK_TEXT)).toHaveLength(5);
    for (const k of Object.keys(STRUCTURE_NOTE_TEXT)) expect(Object.keys(CHECK_TEXT)).not.toContain(k);
  });
  it("the banner states what it is and what it is not; the M4-C disclaimer is unchanged", () => {
    expect(synthesisBanner(12, 4)).toBe("Synthesis by AI from 12 passages of 4 sources. It reports what the passages sent say; it is not a review of your library.");
    expect(DISCLAIMER).toBe("Matching text or numbers does not show that a statement is correct or that a passage supports it.");
    expect(DIFFERENCES_NOTE).toMatch(/has not checked/);
  });
});
