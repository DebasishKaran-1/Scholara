import type { Evidence } from "../../types";
import { clampTitle, type StoredCitation, type StoredStatement } from "../conversation";
import { fingerprint } from "./fingerprint";
import { CHECK_TEXT, CHIP_CODES } from "./checks";
import type { CheckCode } from "../types";

/**
 * Wording and pure logic for the grounding UI (M4-C, docs/M4-C-plan.md 6.4, 6.5, 8). No React, so it is unit-tested directly
 * and the language guard can read every user-visible string from here. Nothing here claims a statement is correct or supported.
 */

/** Shown on every AI answer that has text. The only place "supports" appears, and it is negated. */
export const DISCLAIMER = "Matching text or numbers does not show that a statement is correct or that a passage supports it.";

export const TAG_TEXT = {
  interpretation: "AI interpretation",
  fact: "No citation. May state a fact.",
  notChecked: "not checked",
} as const;

/**
 * Shared look for the small inline tags that follow a statement (M4-C) or a synthesis section (M4-D). Kept here, next to
 * the wording, so every tag in the grounding UI reads the same way: a quiet label, never an alert banner. "muted" is a
 * neutral note (grouped, AI interpretation); "warn" is still a caution (uncited, a check that failed) but restrained,
 * a thin tint rather than a solid fill, so it does not read as an error.
 */
export const TAG_CLASS = {
  muted: "mx-0.5 inline-block rounded-full bg-elevated px-1.5 py-px align-baseline text-[10px] font-medium text-muted",
  warn: "mx-0.5 inline-block rounded-full border border-amber-400/25 bg-amber-400/[0.06] px-1.5 py-px align-baseline text-[10px] font-medium text-amber-300/90",
} as const;

export const groupTag = (sentences: number) => `follows ${sentences} sentences`;

/** Titles (hover text) of the statement tags. */
export const TAG_TITLE = {
  cited_group: "A citation follows several sentences. Scholara cannot tell which of them the citation is meant for.",
  interpretation: "The AI marked this as its own interpretation. It is not evidence.",
  fact: "This sentence has no citation and looks like a statement of fact (a number, a quotation or a reporting phrase).",
} as const;

/** Only these results are shown as chips; a found result is shown quietly in the card. */
export const chipChecks = (s: StoredStatement) => (s.checks ?? []).filter((c) => CHIP_CODES.has(c.code));
export const checkLine = (code: CheckCode) => CHECK_TEXT[code];

export interface GroundingCounts {
  cited: number;
  grouped: number;
  interpretation: number;
  uncited: number;
  mayStateFact: number;
  notFound: number;
}

export function groundingCounts(statements: readonly StoredStatement[]): GroundingCounts {
  const n: GroundingCounts = { cited: 0, grouped: 0, interpretation: 0, uncited: 0, mayStateFact: 0, notFound: 0 };
  for (const s of statements) {
    if (s.cls === "cited") n.cited++;
    else if (s.cls === "cited_group") n.grouped++;
    else if (s.cls === "interpretation") n.interpretation++;
    else n.uncited++;
    if (s.mayStateFact) n.mayStateFact++;
    n.notFound += (s.checks ?? []).filter((c) => c.code === "quote_not_found" || c.code === "figure_not_found").length;
  }
  return n;
}

/** The footer counts line. Counts are of statements; the fact flag and the checks are counted separately. */
export function countsLine(c: GroundingCounts): string {
  const parts = [`${c.cited} cited`, `${c.grouped} grouped`, `${c.interpretation} AI interpretation`, `${c.uncited} uncited`];
  const extra: string[] = [];
  if (c.mayStateFact > 0) extra.push(`${c.mayStateFact} may state a fact`);
  if (c.notFound > 0) extra.push(`${c.notFound} quotation or number not found`);
  return `${parts.join(" · ")}${extra.length ? ` — ${extra.join(", ")}` : ""}`;
}

/* ---------- change detection (plan 6.3): separate states, never overwrites the answer-time snapshot ---------- */

export type ChangeState = "unchanged" | "changed" | "unknown";

export interface LiveChange {
  /** The text of the record field the passage was cut from changed since the answer. */
  content: ChangeState;
  /** The source's title or details changed. */
  details: ChangeState;
  /** The PDF file was replaced (its hash differs). */
  pdf: ChangeState;
}

export const CHANGE_NOTE = {
  content: "This record has changed since the answer. The text shown is the text that was sent.",
  details: "The source's details have changed since the answer.",
  pdf: "The PDF file has changed since the answer.",
} as const;

export interface LiveRecords {
  evidence?: Pick<Evidence, "excerpt" | "notes" | "type">;
  sourceTitle?: string;
  fileHash?: string;
}

const cmp = (stored: string | undefined, live: string | undefined): ChangeState => (stored === undefined || live === undefined ? "unknown" : stored === live ? "unchanged" : "changed");

export function changeStates(c: Pick<StoredCitation, "fieldFp" | "sourceTitle" | "fileHash" | "cls">, live: LiveRecords): LiveChange {
  let content: ChangeState = "unknown";
  if (live.evidence && c.fieldFp !== undefined) {
    // The cited field is either the excerpt or the margin notes; either matching means it is unchanged.
    const fps = [fingerprint(live.evidence.excerpt), fingerprint(live.evidence.notes)];
    content = fps.includes(c.fieldFp) ? "unchanged" : "changed";
  }
  return { content, details: cmp(c.sourceTitle, live.sourceTitle === undefined ? undefined : clampTitle(live.sourceTitle)), pdf: cmp(c.fileHash, live.fileHash) };
}

export const anyChange = (c: LiveChange) => c.content === "changed" || c.details === "changed" || c.pdf === "changed";
