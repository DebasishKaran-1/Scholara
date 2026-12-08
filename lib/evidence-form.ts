import { EVIDENCE_TYPES, parseTagText } from "./evidence";
import type { EvidenceErrors, EvidenceInput } from "./evidence";
import type { Evidence, EvidenceType } from "./types";

/** Text-only state of the evidence form, so unsaved changes can be detected and the form can be tested without React. */
export interface EvidenceFormValues {
  sourceId: string;
  type: EvidenceType;
  excerpt: string;
  pages: string;
  section: string;
  location: string;
  notes: string;
  /** Typed as one line: "memory, sleep". */
  tags: string;
}

export const emptyEvidenceForm = (sourceId = "", type: EvidenceType = "quotation"): EvidenceFormValues => ({
  sourceId, type, excerpt: "", pages: "", section: "", location: "", notes: "", tags: "",
});

export const formFromEvidence = (e: Evidence): EvidenceFormValues => ({
  sourceId: e.sourceId, type: e.type, excerpt: e.excerpt, pages: e.pages ?? "", section: e.section ?? "", location: e.location ?? "", notes: e.notes, tags: e.tags.join(", "),
});

export const evidenceInputFromForm = (v: EvidenceFormValues): EvidenceInput => ({
  sourceId: v.sourceId, type: v.type, excerpt: v.excerpt, notes: v.notes, pages: v.pages, section: v.section, location: v.location, tags: parseTagText(v.tags),
});

/** True when anything differs from the form as it opened. Compared as typed, so even whitespace counts. */
export const isEvidenceFormDirty = (a: EvidenceFormValues, b: EvidenceFormValues): boolean =>
  (Object.keys(a) as (keyof EvidenceFormValues)[]).some((k) => a[k] !== b[k]);

export const EVIDENCE_FIELD_ORDER: (keyof EvidenceErrors)[] = ["source", "type", "excerpt", "pages", "section", "location", "notes", "tags"];

export const EXCERPT_LABELS: Record<EvidenceType, string> = {
  quotation: "Quotation (the source's exact words)",
  paraphrase: "Paraphrased passage",
  finding: "Finding",
  statistic: "Statistic or data",
  note: "Note",
};

export const isEvidenceType = (v: string): v is EvidenceType => (EVIDENCE_TYPES as readonly string[]).includes(v);
