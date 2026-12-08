/** Stable, never-reused identifier. Migrated sources keep "S1".."S4"; new ones are "src-xxxxxxxx". */
export type SourceId = string;

export type SourceType =
  | "journal-article"
  | "conference-paper"
  | "book"
  | "book-chapter"
  | "thesis"
  | "report"
  | "website"
  | "preprint"
  | "other";

/** One author. Array order on a Source is authorship order. Organisations use `family` alone. */
export interface Author {
  given?: string;
  family: string;
}

export interface Source {
  id: SourceId;
  type: SourceType;
  title: string;
  authors: Author[];
  /** Journal, proceedings, book or website name. */
  containerTitle?: string;
  year?: number;
  /** Stored normalised: lowercase, without a resolver prefix. */
  doi?: string;
  url?: string;
  abstract?: string;
  volume?: string;
  issue?: string;
  /** Page range, e.g. "436-444". */
  pages?: string;
  /** Total page count. Display only. */
  pageCount?: number;
  publisher?: string;
  /** Unix epoch milliseconds. */
  createdAt: number;
  updatedAt: number;
  /** Set when soft-deleted. The record, and every citation of it, is kept so it can be restored. */
  deletedAt?: number;
}

/** A source attached to a document. Unique on (documentId, sourceId). */
export interface DocumentSource {
  documentId: string;
  sourceId: SourceId;
  addedAt: number;
}

export interface ProjectDocument {
  id: string;
  /** The project that owns this document. Always matches the containing Project.id. */
  projectId: string;
  title: string;
  /** HTML content for the editor. */
  content: string;
  /** Unix epoch milliseconds. */
  createdAt: number;
  updatedAt: number;
}

export interface Project {
  id: string;
  name: string;
  documents: ProjectDocument[];
}

export interface OutlineItem {
  id: string;
  level: 1 | 2 | 3;
  text: string;
  pos: number;
}

/** Stable, never-reused identifier of an evidence record ("ev-xxxxxxxx"). */
export type EvidenceId = string;

export type EvidenceType = "quotation" | "paraphrase" | "finding" | "statistic" | "note";

/** Where a record came from. "pdf": captured from text selected in the PDF reader. Later extraction or AI features add their own. */
export type EvidenceOrigin = "manual" | "pdf";

/** Stable, never-reused identifier of an imported PDF ("pdf-xxxxxxxx"). */
export type PdfId = string;

/**
 * Where in an imported PDF a piece of evidence was captured. `page` is the 1-based position in the file,
 * which can differ from the printed page number (that lives in Evidence.pages, as the user typed it).
 * The file may later be removed; the reference is then reported as "PDF removed" and never repointed.
 */
export interface PdfRef {
  fileId: PdfId;
  page: number;
}

/**
 * A piece of evidence taken from one source: what the source says (`excerpt`, kept as captured) and
 * what the user makes of it (`notes`). It points at its source by id and never replaces it. It is
 * global, like sources; documents use it through DocumentEvidence rows.
 */
export interface Evidence {
  id: EvidenceId;
  /** The source this came from. Changes only through an explicit relink. May name a record that no longer exists. */
  sourceId: SourceId;
  type: EvidenceType;
  /** The source's words (quotation) or the captured passage, figure or note. Never empty. */
  excerpt: string;
  /** The user's interpretation. Kept apart from the excerpt. */
  notes: string;
  /** Page or page range as typed, e.g. "12" or "12-14". */
  pages?: string;
  /** Section or heading the evidence appears under. */
  section?: string;
  /** A URL or other location reference (timestamp, figure, paragraph). */
  location?: string;
  /** Set when captured from a PDF. Never changed by editing the record. */
  pdf?: PdfRef;
  /** Lower-case, trimmed, unique. */
  tags: string[];
  origin: EvidenceOrigin;
  createdAt: number;
  updatedAt: number;
}

/** Evidence used in a document. Unique on (documentId, evidenceId). Stored apart from the evidence itself. */
export interface DocumentEvidence {
  documentId: string;
  evidenceId: EvidenceId;
  addedAt: number;
}

export type RightPanelTab = "outline" | "sources" | "evidence" | "references" | "chat";
export type ChatScope = "document" | "selection";
export type SaveStatus = "saved" | "saving" | "unsaved" | "error";

export interface RetrievedPassage {
  sourceId: SourceId;
  section: string;
  excerpt: string;
  score: number;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  /** Plain text with inline [S#] markers. */
  content: string;
  scope?: ChatScope;
  cited?: SourceId[];
  retrieved?: RetrievedPassage[];
}

export type NavItemId = "home" | "writing" | "library" | "highlights" | "insights";

/* ---------- imported PDFs (kept in IndexedDB, not in the localStorage payload) ---------- */

/**
 * pending: imported, text not read yet. extracting: running. done: text found.
 * no-text: nothing selectable (a scan, or blank pages), OCR would be needed. failed: reading the text failed.
 */
export type ExtractionStatus = "pending" | "extracting" | "done" | "no-text" | "failed";

export interface PdfExtraction {
  status: ExtractionStatus;
  /** Pages that hold real text. Set once extraction has finished. */
  pagesWithText?: number;
  /** Plain-language reason when status is "failed". */
  error?: string;
  updatedAt: number;
}

/** Metadata of one imported PDF. The bytes and the extracted text are stored separately, under the same id. */
export interface PdfFile {
  id: PdfId;
  /** The source this file belongs to. A source may have no file, or several. */
  sourceId: SourceId;
  filename: string;
  /** Bytes. */
  size: number;
  /** SHA-256 of the bytes, lower-case hex. Used to detect a file that was already imported. */
  hash: string;
  pageCount: number;
  importedAt: number;
  extraction: PdfExtraction;
}
