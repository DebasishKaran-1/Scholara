import type { EvidenceType } from "../../types";
import type { PassageClass, PassageKind } from "../types";

/**
 * Passage classes (M4-C, plan 5.3 and 4.4). One pure function derives the class from Scholara's own records; the server only
 * checks that a class is coherent with the passage kind and otherwise falls back to the weakest class for that kind. A class
 * can therefore never be raised by a request: a "note" passage can only ever be a user note.
 */

/** kind → accepted classes. The first entry is the default (weakest) used when a class is missing or incoherent. */
export const KIND_CLASSES: Record<PassageKind, readonly PassageClass[]> = {
  evidence: ["evidence_unclassified", "source_quotation", "captured_finding", "captured_statistic", "user_paraphrase"],
  note: ["user_note"],
  pdf: ["pdf_text"],
  source: ["source_details"],
  draft: ["user_draft"],
  selection: ["user_selection"],
};

export const defaultClass = (kind: PassageKind): PassageClass => KIND_CLASSES[kind][0];

/** The class to use for `kind`: the one given when coherent, otherwise the default. Never upgrades. */
export function coherentClass(kind: PassageKind, cls: unknown): PassageClass {
  return typeof cls === "string" && (KIND_CLASSES[kind] as readonly string[]).includes(cls) ? (cls as PassageClass) : defaultClass(kind);
}

export const isPassageClass = (v: unknown): v is PassageClass => typeof v === "string" && Object.values(KIND_CLASSES).some((list) => (list as readonly string[]).includes(v));

/**
 * The kind and class of an evidence excerpt (browser, at send time and at display time). An `Evidence.type = "note"` excerpt is
 * the user's own note: it is sent as kind "note" and never as research (R3).
 */
export function evidenceExcerptClass(type: EvidenceType): { kind: PassageKind; cls: PassageClass } {
  switch (type) {
    case "quotation":
      return { kind: "evidence", cls: "source_quotation" };
    case "finding":
      return { kind: "evidence", cls: "captured_finding" };
    case "statistic":
      return { kind: "evidence", cls: "captured_statistic" };
    case "paraphrase":
      return { kind: "evidence", cls: "user_paraphrase" };
    case "note":
      return { kind: "note", cls: "user_note" };
  }
}

/** The word shown to the model in a passage heading. */
export const CLASS_WORD: Record<PassageClass, string> = {
  source_quotation: "source quotation",
  captured_finding: "captured finding",
  captured_statistic: "captured statistic",
  user_paraphrase: "your paraphrase",
  user_note: "your note",
  pdf_text: "PDF text",
  source_details: "source details",
  user_draft: "your draft",
  user_selection: "your selection",
  evidence_unclassified: "evidence record",
};

/** The label shown to the user (chips and card). */
export const CLASS_LABEL: Record<PassageClass, string> = {
  source_quotation: "Source quotation",
  captured_finding: "Captured finding",
  captured_statistic: "Captured statistic",
  user_paraphrase: "Your paraphrase",
  user_note: "Your note",
  pdf_text: "PDF text",
  source_details: "Source details",
  user_draft: "Your draft",
  user_selection: "Your selection",
  evidence_unclassified: "Evidence record",
};

export type Bucket = "source" | "captured" | "yours";

/** Source text / captured records / the user's own words. Only the first two are research material. */
export const BUCKET: Record<PassageClass, Bucket> = {
  source_quotation: "source",
  pdf_text: "source",
  source_details: "source",
  captured_finding: "captured",
  captured_statistic: "captured",
  evidence_unclassified: "captured",
  user_paraphrase: "yours",
  user_note: "yours",
  user_draft: "yours",
  user_selection: "yours",
};

export const BUCKET_LABEL: Record<Bucket, string> = { source: "Source text", captured: "Captured records", yours: "Your words" };

/** The descriptor line for a quotation matched in a passage of this class (plan V5b). Never part of a check result. */
export const DESCRIPTOR: Record<Bucket, string> = {
  source: "Matched passage: source text.",
  captured: "Matched passage: captured record.",
  yours: "Matched passage: your own words, not source text.",
};
