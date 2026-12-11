import type { DocumentEvidence, DocumentSource, Evidence, PdfFile, Source } from "../types";

/**
 * The records exchanged between the browser and the server (sync, import, export). Shared by both sides, so it contains no server
 * code. Shapes are the client's own types plus the fields sync needs. `rev` is assigned by the server and is never trusted
 * from the client; `baseRev` is the revision a document edit was based on.
 */

export interface WireProject {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
  rev?: number;
}
export interface WireDocument {
  id: string;
  projectId: string;
  title: string;
  content: string;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
  rev?: number;
  /** Revision of the server copy this edit was made from. Absent for a new document. */
  baseRev?: number;
}
export type WireSource = Source & { rev?: number };
export type WireEvidence = Evidence & { deletedAt?: number; rev?: number };
export type WireDocumentSource = DocumentSource & { deletedAt?: number; rev?: number };
export type WireDocumentEvidence = DocumentEvidence & { deletedAt?: number; rev?: number };
export type WirePdfFile = PdfFile & { deletedAt?: number; updatedAt?: number; rev?: number; objectKey?: string };

export interface WireLibrary {
  projects: WireProject[];
  documents: WireDocument[];
  sources: WireSource[];
  attachments: WireDocumentSource[];
  evidence: WireEvidence[];
  evidenceLinks: WireDocumentEvidence[];
  pdfFiles: WirePdfFile[];
}

export const emptyWire = (): WireLibrary => ({ projects: [], documents: [], sources: [], attachments: [], evidence: [], evidenceLinks: [], pdfFiles: [] });

/** What the server returns for a pull. `cursor` is the highest revision included. */
export interface PullResult extends WireLibrary {
  cursor: number;
}

export interface DocumentConflict {
  id: string;
  /** The server's copy, which the client keeps next to its own as a conflicted copy. */
  server: WireDocument;
}

export interface PushResult {
  applied: Record<keyof WireLibrary, number>;
  conflicts: DocumentConflict[];
  cursor: number;
}

export interface ImportReport {
  batchId: string;
  /** Rows written by this call, per table. A repeat of the same import reports zero created and zero updated. */
  created: Record<keyof WireLibrary, number>;
  updated: Record<keyof WireLibrary, number>;
  unchanged: Record<keyof WireLibrary, number>;
  /** Documents whose id already existed with different content: the older text was kept as a separate "conflicted copy". */
  conflictedCopies: { id: string; copyId: string }[];
}

export const WIRE_KEYS: readonly (keyof WireLibrary)[] = ["projects", "documents", "sources", "attachments", "evidence", "evidenceLinks", "pdfFiles"];
