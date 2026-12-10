import { sourcesForDocument } from "../../attachments";
import { citedSourceIds } from "../../citations";
import { renderCitation } from "../../citation-style";
import { findDocument } from "../../documents";
import { evidenceForDocument, evidenceSourceState } from "../../evidence";
import type { DocumentEvidence, DocumentSource, Evidence, PdfFile, PdfId, Project, Source, SourceId } from "../../types";
import { evidenceExcerptClass } from "../grounding/class";
import { documentParagraphs } from "../document-text";
import type { ChatScope, ContextPassage } from "../types";
import type { Rankable } from "./rank";

/**
 * Builds the candidate passages for one question from the research Scholara already holds (approved decision A5).
 * Reads only; never writes to any store. Deleted sources, evidence of deleted or missing sources and PDFs whose text is
 * not available are left out, and the reasons are counted so the answer can say what it could not see.
 */

export interface ResearchSnapshot {
  projects: Project[];
  activeDocId: string | null;
  /** Live editor HTML by document id; falls back to the saved content. */
  html?: Readonly<Record<string, string>>;
  sources: readonly Source[];
  attachments: readonly DocumentSource[];
  evidence: readonly Evidence[];
  evidenceLinks: readonly DocumentEvidence[];
  files: readonly PdfFile[];
  readPages: (id: PdfId) => Promise<readonly string[] | undefined>;
}

/**
 * A candidate passage. The extra fields are CLIENT-ONLY references used to fingerprint a passage once it is actually sent
 * (plan 6.3): they are never part of the request body and never reach the server.
 */
export interface Candidate extends ContextPassage, Rankable {
  /** The whole record field this passage was cut from (evidence excerpt, notes, source text, or the PDF page). */
  field?: string;
  sourceTitle?: string;
  /** PdfFile.hash of a PDF passage. */
  fileHash?: string;
}

export interface Collected {
  candidates: Candidate[];
  skipped: { pdfsWithoutText: number; pdfsOfDeletedSources: number; evidenceOfMissingSources: number; deletedSources: number };
}

/** PDF pages longer than this are split into several passages of the same page. */
export const MAX_PASSAGE_CHARS = 1200;
export const BOOST_LINKED = 1.6;
export const BOOST_CITED = 1.3;

/** "Lovelace (2020)" for a source, from the live library. */
export const sourceLabel = (s: Source): string =>
  renderCitation({ ids: [s.id], locators: {}, mode: "narrative", label: null }, (id) => (id === s.id ? s : undefined)).text;

/** Splits text at sentence ends into pieces of at most `max` characters (a single over-long sentence is cut). */
export function splitPassage(text: string, max = MAX_PASSAGE_CHARS): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean ? [clean] : [];
  const sentences = clean.match(/[^.!?]+(?:[.!?]+|$)\s*/g) ?? [clean];
  const out: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && cur.length + s.length > max) {
      out.push(cur.trim());
      cur = "";
    }
    if (s.length > max) {
      for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max).trim());
      continue;
    }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}

export async function collectCandidates(snap: ResearchSnapshot, scope: ChatScope, selection?: string): Promise<Collected> {
  const skipped = { pdfsWithoutText: 0, pdfsOfDeletedSources: 0, evidenceOfMissingSources: 0, deletedSources: 0 };
  const candidates: Candidate[] = [];
  const byId = new Map(snap.sources.map((s) => [s.id, s]));
  const lookup = (id: SourceId) => byId.get(id);
  const active = findDocument(snap.projects, snap.activeDocId);
  const htmlOf = (id: string, saved: string) => snap.html?.[id] ?? saved;

  // Relationship signals for the active document.
  const attached = new Set<SourceId>(active ? sourcesForDocument(snap.attachments, snap.sources, active.doc.id).map((s) => s.id) : []);
  const linkedEvidence = new Set(active ? evidenceForDocument(snap.evidence, snap.evidenceLinks, active.doc.id).map((e) => e.id) : []);
  const cited = new Set<SourceId>(active ? citedSourceIds(htmlOf(active.doc.id, active.doc.content)) : []);
  const sourceBoost = (id: SourceId) => (attached.has(id) ? BOOST_LINKED : cited.has(id) ? BOOST_CITED : 1);

  // The selection always goes first and whole (A5: the 280-character display copy is not used).
  if (scope === "selection" && selection?.trim()) {
    candidates.push({ kind: "selection", cls: "user_selection", label: "Your selection", text: selection.trim(), ref: active ? { documentId: active.doc.id } : {}, pinned: true });
  }

  // The user's own writing: the active document, and in project scope every document of the project.
  const docs = !active ? [] : scope === "project" ? active.project.documents : [active.doc];
  for (const d of docs) {
    for (const p of documentParagraphs(htmlOf(d.id, d.content), lookup)) {
      if (p.isHeading) continue;
      for (const piece of splitPassage(p.text)) {
        candidates.push({
          kind: "draft",
          cls: "user_draft",
          label: `Your draft “${d.title}”${p.heading ? `, ${p.heading}` : ""}`,
          text: piece,
          ref: { documentId: d.id },
        });
      }
    }
  }

  // Sources (metadata and abstract). Deleted sources are never offered as evidence.
  for (const s of snap.sources) {
    if (s.deletedAt !== undefined) {
      skipped.deletedSources++;
      continue;
    }
    const meta = [s.title, s.containerTitle, s.year].filter(Boolean).join(". ");
    const sourceText = s.abstract ? `${meta}. Abstract: ${s.abstract.replace(/\s+/g, " ").trim()}`.slice(0, MAX_PASSAGE_CHARS * 2) : meta;
    candidates.push({
      kind: "source",
      cls: "source_details",
      field: sourceText,
      sourceTitle: s.title,
      label: sourceLabel(s),
      text: sourceText,
      keywords: s.authors.map((a) => a.family).join(" "),
      ref: { sourceId: s.id },
      boost: sourceBoost(s.id),
    });
  }

  // Evidence: the excerpt is evidence; the notes are the user's own words and are a separate passage.
  for (const e of snap.evidence) {
    if (evidenceSourceState(e, lookup) !== "ok") {
      skipped.evidenceOfMissingSources++;
      continue;
    }
    const s = byId.get(e.sourceId)!;
    const where = e.pdf ? `, PDF page ${e.pdf.page}` : e.pages ? `, p. ${e.pages}` : "";
    const boost = linkedEvidence.has(e.id) ? BOOST_LINKED : sourceBoost(e.sourceId);
    const ref = { sourceId: e.sourceId, evidenceId: e.id, ...(e.pdf ? { fileId: e.pdf.fileId, page: e.pdf.page } : {}) };
    // The excerpt's class comes from the record's type. An Evidence.type = "note" excerpt is the user's own note, so it is
    // sent as a note, never as research (plan R3).
    const ex = evidenceExcerptClass(e.type);
    for (const piece of splitPassage(e.excerpt))
      candidates.push({ kind: ex.kind, cls: ex.cls, field: e.excerpt, sourceTitle: s.title, label: ex.kind === "note" ? `Your note on ${sourceLabel(s)}${where}` : `${sourceLabel(s)}${where}`, text: piece, keywords: e.tags.join(" "), ref, boost });
    if (e.notes.trim()) {
      for (const piece of splitPassage(e.notes)) candidates.push({ kind: "note", cls: "user_note", field: e.notes, sourceTitle: s.title, label: `Your note on ${sourceLabel(s)}`, text: piece, keywords: e.tags.join(" "), ref, boost });
    }
  }

  // PDF pages: only files whose text was extracted, of sources that are not deleted. Read sequentially (one file at a time).
  for (const f of snap.files) {
    const s = byId.get(f.sourceId);
    if (!s || s.deletedAt !== undefined) {
      skipped.pdfsOfDeletedSources++;
      continue;
    }
    if (f.extraction.status !== "done") {
      skipped.pdfsWithoutText++;
      continue;
    }
    const pages = await snap.readPages(f.id);
    if (!pages) {
      skipped.pdfsWithoutText++;
      continue;
    }
    pages.forEach((pageText, i) => {
      for (const piece of splitPassage(pageText)) {
        candidates.push({
          kind: "pdf",
          cls: "pdf_text",
          field: pageText,
          sourceTitle: s.title,
          fileHash: f.hash,
          label: `${sourceLabel(s)}, PDF page ${i + 1}`,
          text: piece,
          ref: { sourceId: s.id, fileId: f.id, page: i + 1 },
          boost: sourceBoost(s.id),
        });
      }
    });
  }

  return { candidates, skipped };
}
