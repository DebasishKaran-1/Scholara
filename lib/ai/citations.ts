import { resolveCitation } from "../citations";
import { evidenceSourceState } from "../evidence";
import { pdfRefState } from "../pdf-files";
import type { Evidence, PdfFile, Source } from "../types";
import type { AiEvent, FlagReason, Manifest, ManifestEntry, PassageRef } from "./types";

/**
 * Passage citations (approved decision A8, Revision 3).
 *
 * The model cites with markers such as [P3]. This module:
 * - parses markers out of the streamed text, even when a marker is split across chunks ("[P" + "12]");
 * - validates each marker against the request's manifest (unknown and malformed markers are dropped and flagged);
 * - flags reference-like text the model wrote itself ("(Smith, 2020)", "p. 12"), because page numbers and authors must
 *   only ever come from the manifest;
 * - re-checks a citation against the live library each time it is shown (deleted, missing, PDF removed), never
 *   redirecting it to another record.
 *
 * A valid citation proves only that the cited passage exists and was sent with the question. It does not prove the
 * passage supports the claim; the interface shows the model's words as interpretation.
 */

/* ---------- streaming marker parser ---------- */

/** Longest text held back while waiting to see whether a "[" starts a marker. */
const MAX_PENDING = 12;
const MARKER = /^\[P(\d{1,4})\]/;
const MAYBE_MARKER = /^\[(?:P(?:\d{0,4})?)?$/;
const MALFORMED = /^\[P(?:-?\d*|[^\]\d][^\]]{0,6})\]/;

export type ParsedPiece = { type: "text"; text: string } | { type: "marker"; marker: string; raw: string } | { type: "malformed"; raw: string };

/** Incremental parser. `push` returns what is certain so far; `end` flushes the rest. */
export class MarkerParser {
  private pending = "";
  push(chunk: string): ParsedPiece[] {
    this.pending += chunk;
    return this.drain(false);
  }
  end(): ParsedPiece[] {
    return this.drain(true);
  }
  private drain(final: boolean): ParsedPiece[] {
    const out: ParsedPiece[] = [];
    let text = "";
    let s = this.pending;
    while (s.length > 0) {
      const open = s.indexOf("[");
      if (open < 0) {
        text += s;
        s = "";
        break;
      }
      text += s.slice(0, open);
      s = s.slice(open);
      const m = s.match(MARKER);
      if (m) {
        if (text) {
          out.push({ type: "text", text });
          text = "";
        }
        out.push({ type: "marker", marker: `P${Number(m[1])}`, raw: m[0] });
        s = s.slice(m[0].length);
        continue;
      }
      const bad = s.match(MALFORMED);
      if (bad) {
        if (text) {
          out.push({ type: "text", text });
          text = "";
        }
        out.push({ type: "malformed", raw: bad[0] });
        s = s.slice(bad[0].length);
        continue;
      }
      if (!final && s.length < MAX_PENDING && MAYBE_MARKER.test(s)) break; // wait for more text
      text += "[";
      s = s.slice(1);
    }
    if (text) out.push({ type: "text", text });
    this.pending = s;
    return out;
  }
}

/* ---------- validation against the manifest ---------- */

export interface CitationTracker {
  /** Feed streamed model text; returns the events to send (text with markers removed, citations, flags). */
  push(chunk: string): AiEvent[];
  /** Flush at the end of the stream, including reference-like text found in the whole answer. */
  end(): AiEvent[];
  /** The answer text as shown, markers removed. */
  readonly text: string;
  /** Markers that resolved, in order of appearance. */
  readonly cited: readonly ManifestEntry[];
}

export function createCitationTracker(manifest: Manifest): CitationTracker {
  const parser = new MarkerParser();
  let text = "";
  const cited: ManifestEntry[] = [];
  const toEvents = (pieces: ParsedPiece[]): AiEvent[] => {
    const ev: AiEvent[] = [];
    for (const p of pieces) {
      if (p.type === "text") {
        text += p.text;
        ev.push({ type: "text", text: p.text });
      } else if (p.type === "malformed") {
        ev.push({ type: "flag", reason: "malformed_marker", raw: p.raw, at: text.length });
      } else {
        const entry = manifest.get(p.marker);
        if (!entry) ev.push({ type: "flag", reason: "unknown_marker", raw: p.raw, at: text.length });
        else {
          cited.push(entry);
          ev.push({ type: "citation", marker: entry.marker, at: text.length, kind: entry.kind, ref: { ...entry.ref }, label: entry.label });
        }
      }
    }
    return mergeText(ev);
  };
  return {
    push: (chunk) => toEvents(parser.push(chunk)),
    end: () => {
      const ev = toEvents(parser.end());
      for (const f of findFreeTextReferences(text)) ev.push({ type: "flag", reason: f.reason, raw: f.raw, at: f.at });
      return ev;
    },
    get text() {
      return text;
    },
    get cited() {
      return cited;
    },
  };
}

/** Joins adjacent text events so the stream is not flooded with tiny pieces. */
function mergeText(ev: AiEvent[]): AiEvent[] {
  const out: AiEvent[] = [];
  for (const e of ev) {
    const last = out.at(-1);
    if (e.type === "text" && last?.type === "text") out[out.length - 1] = { type: "text", text: last.text + e.text };
    else out.push(e);
  }
  return out;
}

/* ---------- reference-like text the model wrote itself ---------- */

const AUTHOR_YEAR = /\((?:[A-Z][\p{L}'’-]+(?:\s+(?:et al\.|and|&)\s*(?:[A-Z][\p{L}'’-]+)?)?,?\s+)(?:19|20)\d{2}[a-z]?(?:,\s*pp?\.\s*\d+(?:[-–]\d+)?)?\)/gu;
const PAGE_REF = /\b(?:pp?\.|pages?)\s*\d+(?:\s*[-–]\s*\d+)?/gi;

/** Author-year citations and page numbers written as free text. They are never trusted, only flagged. */
export function findFreeTextReferences(text: string): { reason: FlagReason; raw: string; at: number }[] {
  const out: { reason: FlagReason; raw: string; at: number }[] = [];
  const authorSpans: [number, number][] = [];
  for (const m of text.matchAll(AUTHOR_YEAR)) {
    out.push({ reason: "free_text_reference", raw: m[0], at: m.index! + m[0].length });
    authorSpans.push([m.index!, m.index! + m[0].length]);
  }
  for (const m of text.matchAll(PAGE_REF)) {
    if (authorSpans.some(([a, b]) => m.index! >= a && m.index! < b)) continue;
    out.push({ reason: "free_text_page", raw: m[0], at: m.index! + m[0].length });
  }
  return out.sort((a, b) => a.at - b.at);
}

/* ---------- display-time check against the live library ---------- */

export type CitationDisplayState =
  | "ok"
  /** The source is soft-deleted (restorable). */
  | "deleted"
  /** The source or evidence record no longer exists. */
  | "missing"
  /** The PDF file was removed from the library. */
  | "pdf-removed";

export interface LiveLibrary {
  sources: readonly Source[];
  evidence: readonly Evidence[];
  files: readonly PdfFile[];
  /** False while the PDF library is still loading; a file reference is then not reported as removed. */
  filesReady: boolean;
}

/** Re-checks a citation's record each time it is shown. Never substitutes another record. */
export function citationDisplayState(ref: PassageRef, lib: LiveLibrary): CitationDisplayState {
  if (ref.evidenceId !== undefined) {
    const e = lib.evidence.find((x) => x.id === ref.evidenceId);
    if (!e) return "missing";
    const s = evidenceSourceState(e, (id) => lib.sources.find((x) => x.id === id));
    if (s !== "ok") return s;
  }
  if (ref.sourceId !== undefined) {
    const r = resolveCitation(lib.sources, ref.sourceId);
    if (r.status === "unknown") return "missing";
    if (r.status === "deleted") return "deleted";
  }
  if (ref.fileId !== undefined) {
    const st = pdfRefState({ fileId: ref.fileId }, lib.files, lib.filesReady);
    if (st === "removed") return "pdf-removed";
  }
  return "ok";
}
