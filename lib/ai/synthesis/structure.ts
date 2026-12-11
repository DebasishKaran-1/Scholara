import type { StoredMessage, StoredSection, StoredStatement } from "../conversation";
import type { SectionId } from "../types";

/**
 * Derived structure of a synthesis (M4-D plan 8.2, 8.3, 7.3, decision D5). Pure functions of what is already stored on the
 * message: `statements`, `citations`, `sections`, `synthesis` and `context.report`. Nothing here is stored, and nothing here
 * is a check result: the five check codes of M4-C stay exactly five. Structure notes are neutral facts about the markers of a
 * statement and the section the model put it under; they never say that a claim is right, supported or in conflict.
 */

/* ---------- which section a statement is in ---------- */

/** The last stored section that starts at or before the statement (the section is the MODEL'S label). */
export function statementSection(sections: readonly StoredSection[] | undefined, statementFrom: number): StoredSection | undefined {
  let found: StoredSection | undefined;
  for (const s of sections ?? []) {
    if (s.at <= statementFrom) found = s;
    else break;
  }
  return found;
}

/* ---------- sources behind a statement ---------- */

const P_MARKER = /^P\d+$/;

/**
 * Source ids of a message's markers, from the passages that were SENT (`context.report.sent`), then from the citations. A
 * marker whose passage has no `sourceId` maps to undefined: it is never counted as "a source", so a note that depends on it
 * is suppressed instead of guessed (plan 8.2).
 */
export function markerSources(message: Pick<StoredMessage, "citations" | "context">): ReadonlyMap<string, string | undefined> {
  const map = new Map<string, string | undefined>();
  for (const c of message.citations) if (!map.has(c.marker)) map.set(c.marker, c.ref.sourceId);
  for (const p of message.context?.report?.sent ?? []) map.set(p.marker, p.ref.sourceId);
  return map;
}

/** Distinct source ids a statement cites, or null when any of its markers has no source id (unknown). */
function statementSources(s: StoredStatement, sources: ReadonlyMap<string, string | undefined>): Set<string> | null {
  const out = new Set<string>();
  for (const m of s.markers) {
    if (!P_MARKER.test(m)) continue;
    const id = sources.get(m);
    if (id === undefined) return null;
    out.add(id);
  }
  return out;
}

/* ---------- structure notes ---------- */

export type StructureNoteCode = "common_one_source" | "single_many_sources" | "differences_one_source" | "interpretation_untagged" | "interpretation_in_findings" | "unknown_section";

/** The closed table of note texts. The language guard reads every value. Exactly six rows. */
export const STRUCTURE_NOTE_TEXT: Readonly<Record<StructureNoteCode, string>> = {
  common_one_source: "Listed as common, but its citations are from one source.",
  single_many_sources: "Listed as one source only, but it cites several sources.",
  differences_one_source: "All positions here are cited to one source.",
  interpretation_untagged: "Under Interpretation, but not tagged as AI interpretation.",
  interpretation_in_findings: "AI interpretation placed among findings.",
  unknown_section: "Section name not in the standard list.",
};

export interface StructureNote {
  code: StructureNoteCode;
  /** Index into `message.statements`; absent for a note about a whole section. */
  statement?: number;
  /** Index into `message.sections`. */
  section?: number;
}

const FINDINGS: ReadonlySet<SectionId> = new Set(["common", "differences", "single"]);

export function structureNotes(message: Pick<StoredMessage, "statements" | "sections" | "citations" | "context">): StructureNote[] {
  const sections = message.sections ?? [];
  const statements = message.statements ?? [];
  if (sections.length === 0) return []; // no headings: an ordinary answer, no structure to comment on
  const sources = markerSources(message);
  const notes: StructureNote[] = [];

  sections.forEach((sec, i) => {
    if (sec.id === "other") notes.push({ code: "unknown_section", section: i });
  });

  const differences: Set<string>[] = [];
  let differencesCited = 0;
  let differencesUnknown = false;
  statements.forEach((st, i) => {
    const sec = statementSection(sections, st.from);
    if (!sec) return;
    const secIndex = sections.indexOf(sec);
    const set = statementSources(st, sources);
    const cited = st.markers.some((m) => P_MARKER.test(m));
    if (sec.id === "common" && cited && set && set.size === 1) notes.push({ code: "common_one_source", statement: i, section: secIndex });
    if (sec.id === "single" && cited && set && set.size >= 2) notes.push({ code: "single_many_sources", statement: i, section: secIndex });
    if (sec.id === "interpretation" && st.cls !== "interpretation") notes.push({ code: "interpretation_untagged", statement: i, section: secIndex });
    if (FINDINGS.has(sec.id) && st.cls === "interpretation") notes.push({ code: "interpretation_in_findings", statement: i, section: secIndex });
    if (sec.id === "differences" && cited) {
      differencesCited++;
      if (set) differences.push(set);
      else differencesUnknown = true;
    }
  });

  // "Every cited statement in Differences cites the same single source": decided per section, and only when every cited
  // statement's sources are known.
  if (differencesCited > 0 && !differencesUnknown) {
    const union = new Set(differences.flatMap((s) => [...s]));
    if (union.size === 1) {
      const idx = sections.findIndex((s) => s.id === "differences");
      notes.push({ code: "differences_one_source", section: idx });
    }
  }
  return notes;
}

/* ---------- counts ---------- */

export interface SectionCount {
  sectionIndex: number;
  id: SectionId;
  title: string;
  statements: number;
}

export interface SynthesisCounts {
  /** Passages sent with the request, and the distinct sources among them. */
  passages: number;
  sources: number;
  /** Statements before the first heading (a model that wrote text before any section). */
  unsectioned: number;
  bySection: SectionCount[];
}

export function synthesisCounts(message: Pick<StoredMessage, "statements" | "sections" | "context">): SynthesisCounts {
  const sent = message.context?.report?.sent ?? [];
  const sections = message.sections ?? [];
  const bySection: SectionCount[] = sections.map((s, i) => ({ sectionIndex: i, id: s.id, title: s.title, statements: 0 }));
  let unsectioned = 0;
  for (const st of message.statements ?? []) {
    const sec = statementSection(sections, st.from);
    if (!sec) unsectioned++;
    else bySection[sections.indexOf(sec)].statements++;
  }
  return { passages: sent.length, sources: new Set(sent.map((p) => p.ref.sourceId).filter((x): x is string => x !== undefined)).size, unsectioned, bySection };
}

/* ---------- source coverage ---------- */

export type CoverageState = "cited" | "sent_not_cited" | "not_sent";
export type NotSentReason = "no_text" | "budget" | "unknown";

export interface SourceCoverage {
  sourceId: string;
  passagesSent: number;
  statementsCiting: number;
  state: CoverageState;
  /** Only when `state` is "not_sent". "unknown" when the counts cannot say which (both kinds of reason occurred). */
  reason?: NotSentReason;
}

/**
 * One row per source the user selected. A source is "cited" when at least one statement cites one of its sent passages,
 * "sent_not_cited" when passages were sent but no statement cites them, and "not_sent" otherwise. The reason a source was not
 * sent comes from the stored counts only: when just one kind of reason occurred it is known; when both occurred it is not.
 */
export function sourceCoverage(message: Pick<StoredMessage, "statements" | "citations" | "context" | "synthesis">): SourceCoverage[] {
  const selected = message.synthesis?.sourceIds ?? [];
  const sent = message.context?.report?.sent ?? [];
  const sources = markerSources(message);
  const sentBy = new Map<string, number>();
  for (const p of sent) if (p.ref.sourceId !== undefined) sentBy.set(p.ref.sourceId, (sentBy.get(p.ref.sourceId) ?? 0) + 1);
  const citing = new Map<string, number>();
  for (const st of message.statements ?? []) {
    const ids = new Set(st.markers.filter((m) => P_MARKER.test(m)).map((m) => sources.get(m)).filter((x): x is string => x !== undefined));
    for (const id of ids) citing.set(id, (citing.get(id) ?? 0) + 1);
  }
  const note = message.context?.report?.retrievalNote;
  const noText = note?.sourcesWithoutText ?? 0;
  const budget = note?.sourcesOmittedForBudget ?? 0;
  const reason: NotSentReason = noText > 0 && budget === 0 ? "no_text" : budget > 0 && noText === 0 ? "budget" : "unknown";
  return selected.map((sourceId) => {
    const passagesSent = sentBy.get(sourceId) ?? 0;
    const statementsCiting = citing.get(sourceId) ?? 0;
    if (passagesSent === 0) return { sourceId, passagesSent, statementsCiting, state: "not_sent", reason };
    return { sourceId, passagesSent, statementsCiting, state: statementsCiting > 0 ? "cited" : "sent_not_cited" };
  });
}

/* ---------- wording (read by the language guard) ---------- */

export const COVERAGE_TEXT: Readonly<Record<CoverageState, string>> = {
  cited: "Cited in this synthesis",
  sent_not_cited: "Sent, not cited in this synthesis",
  not_sent: "Not sent",
};
export const NOT_SENT_REASON_TEXT: Readonly<Record<NotSentReason, string>> = {
  no_text: "no usable text",
  budget: "left out to fit the free-tier budget",
  unknown: "no usable text, or left out to fit the free-tier budget",
};
export const DIFFERENCES_NOTE = "Scholara has not checked whether these passages conflict.";
export const COVERAGE_TITLE = "Source coverage";
export const synthesisBanner = (passages: number, sources: number): string =>
  `Synthesis by AI from ${passages} passage${passages === 1 ? "" : "s"} of ${sources} source${sources === 1 ? "" : "s"}. It reports what the passages sent say; it is not a review of your library.`;

/** One line per section for the counts footer: "Common findings: 2 statements". */
export const sectionCountsLine = (c: SynthesisCounts): string =>
  c.bySection.map((s) => `${s.title}: ${s.statements} statement${s.statements === 1 ? "" : "s"}`).join(" · ");
