import type { SectionId } from "../types";

/**
 * The closed list of synthesis sections (M4-D plan 6.3, decision D4). Pure and shared by the prompt tests, the citation
 * tracker, the mock provider and (from S3) the browser. The section is the MODEL'S label; Scholara never treats it as
 * proof of content.
 */

export type StandardSectionId = Exclude<SectionId, "other">;

export const SECTION_HEADINGS: Readonly<Record<StandardSectionId, string>> = {
  common: "Common findings",
  differences: "Differences and conflicts",
  single: "Reported by one source only",
  gaps: "Not covered by the passages sent",
  interpretation: "Interpretation (AI)",
};

export const SECTION_ORDER: readonly StandardSectionId[] = ["common", "differences", "single", "gaps", "interpretation"];

/** Title shown for a heading the model invented (never one of the five standard sections). */
export const OTHER_SECTION_TITLE = "Other";
export const MAX_SECTION_TITLE_CHARS = 60;

const BY_HEADING = new Map(SECTION_ORDER.map((id) => [SECTION_HEADINGS[id].toLowerCase(), id] as const));

export interface ParsedHeading {
  id: SectionId;
  title: string;
  /** Marker-like text found inside the heading (dropped from the title; the tracker flags each one). */
  markers: string[];
}

/**
 * Interprets one COMPLETE line that starts with "#". Exactly "## <standard heading>" (case-insensitive, trailing colon or
 * hashes ignored) is a standard section. Any other heading line, of any level (including "###"), is `other`; its words
 * become the title only when they are plain: a heading with a marker, "[AI]", a digit or a quotation mark is not accepted
 * as a label and shows the fixed title instead.
 */
export function parseHeadingLine(line: string): ParsedHeading {
  const m = /^(#{1,6})[ \t]*(.*)$/.exec(line.replace(/\r$/, ""));
  const level = m?.[1].length ?? 0;
  const words = (m?.[2] ?? "").replace(/[ \t]+#+[ \t]*$/, "").replace(/\s+/g, " ").trim();
  const markers = [...words.matchAll(/\[(?:P-?\d*|AI|[^\]]{0,8})\]/g)].map((x) => x[0]);
  if (level === 2 && markers.length === 0) {
    const std = BY_HEADING.get(words.replace(/:$/, "").trim().toLowerCase());
    if (std) return { id: std, title: SECTION_HEADINGS[std], markers };
  }
  const plain = words.length > 0 && markers.length === 0 && !/[\d"“”„‟]/.test(words) && !/[[\]]/.test(words);
  const title = plain ? (words.length > MAX_SECTION_TITLE_CHARS ? `${words.slice(0, MAX_SECTION_TITLE_CHARS - 1).trimEnd()}…` : words) : OTHER_SECTION_TITLE;
  return { id: "other", title, markers };
}
