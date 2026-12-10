import { resolveCitation } from "../citations";
import { checkStatement } from "./grounding/checks";
import { findFreeTextReferences } from "./grounding/references";
import { finishedLength, groupMarkers, segmentAnswer } from "./grounding/sentences";
import { evidenceSourceState } from "../evidence";
import { pdfRefState } from "../pdf-files";
import type { Evidence, PdfFile, Source } from "../types";
import { parseHeadingLine } from "./synthesis/sections";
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
const AI_MARKER = /^\[AI\]/;
const MAYBE_MARKER = /^\[(?:P(?:\d{0,4})?|A|AI)?$/;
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
      const ai = s.match(AI_MARKER);
      if (ai) {
        if (text) {
          out.push({ type: "text", text });
          text = "";
        }
        out.push({ type: "marker", marker: "AI", raw: ai[0] });
        s = s.slice(ai[0].length);
        continue;
      }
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
  /** Feed streamed model text; returns the events to send (text with markers removed, citations, statements, flags). */
  push(chunk: string): AiEvent[];
  /**
   * Flush at the end of the stream. `complete: false` (the stream was cut, stopped or hit the length limit) means the
   * unfinished last sentence gets no statement and no check (plan 8.4). Reference-like text anywhere in the answer is still flagged.
   */
  end(opts?: { complete?: boolean }): AiEvent[];
  /** The answer text as shown, markers removed. */
  readonly text: string;
  /** Markers that resolved, in order of appearance. */
  readonly cited: readonly ManifestEntry[];
}

export interface TrackerOptions {
  /**
   * Synthesis only (M4-D plan 6.3). Recognises section headings on COMPLETE lines: the heading line is removed from the
   * answer text and replaced by a line break, and a `section` event is emitted. Off by default, so chat is unchanged.
   */
  sections?: boolean;
}

type LineItem = { type: "text"; text: string } | { type: "heading"; line: string };

/**
 * Splits streamed text into plain text and complete heading lines. Text is passed straight through; only a line that
 * begins with "#" is held until its newline arrives, so streaming latency is unaffected for normal text. A heading line
 * cut by the end of the stream is discarded.
 */
class HeadingFilter {
  private held: string | null = null;
  private lineStart = true;
  push(chunk: string): LineItem[] {
    const out: LineItem[] = [];
    let text = "";
    const flush = () => {
      if (text) out.push({ type: "text", text });
      text = "";
    };
    for (const ch of chunk) {
      if (this.held !== null) {
        if (ch === "\n") {
          flush();
          out.push({ type: "heading", line: this.held });
          this.held = null;
          this.lineStart = true;
        } else this.held += ch;
      } else if (this.lineStart && ch === "#") {
        this.held = "#";
        this.lineStart = false;
      } else {
        text += ch;
        this.lineStart = ch === "\n";
      }
    }
    flush();
    return out;
  }
  /** Drops a partial heading line. */
  end(): void {
    this.held = null;
  }
}

export function createCitationTracker(manifest: Manifest, options: TrackerOptions = {}): CitationTracker {
  const parser = new MarkerParser();
  const headings = options.sections ? new HeadingFilter() : null;
  let text = "";
  let seq = 0;
  const cited: ManifestEntry[] = [];
  const marks: { at: number; marker: string }[] = [];
  const flagged = new Set<string>();
  let emitted = 0;
  let swept = 0;

  const flag = (reason: FlagReason, raw: string, at: number): AiEvent => ({ type: "flag", seq: ++seq, reason, raw, at });
  const refFlags = (body: string, base: number): AiEvent[] => {
    const out: AiEvent[] = [];
    for (const f of findFreeTextReferences(body)) {
      const key = `${f.reason}|${base + f.at}|${f.raw}`;
      if (flagged.has(key)) continue;
      flagged.add(key);
      out.push(flag(f.reason, f.raw, base + f.at));
    }
    return out;
  };

  const toEvents = (pieces: ParsedPiece[]): AiEvent[] => {
    const ev: AiEvent[] = [];
    for (const p of pieces) {
      if (p.type === "text") {
        text += p.text;
        ev.push({ type: "text", text: p.text });
      } else if (p.type === "malformed") {
        ev.push(flag("malformed_marker", p.raw, text.length));
      } else if (p.marker === "AI") {
        marks.push({ at: text.length, marker: "AI" });
      } else {
        const entry = manifest.get(p.marker);
        if (!entry) ev.push(flag("unknown_marker", p.raw, text.length));
        else {
          cited.push(entry);
          marks.push({ at: text.length, marker: entry.marker });
          const groups = groupMarkers(text, marks);
          const group = groups.at(-1);
          const seg = group ? segmentAnswer(text, groups, false).find((s) => s.groupAt === group.at) : undefined;
          ev.push({ type: "citation", seq: ++seq, marker: entry.marker, from: seg ? seg.from : text.length, at: text.length, kind: entry.kind, ref: { ...entry.ref }, label: entry.label });
        }
      }
    }
    return mergeText(ev);
  };

  /** A recognised heading: becomes a line break in the text, a `section` event, and flags for any marker it contained. */
  const heading = (line: string): AiEvent[] => {
    const h = parseHeadingLine(line);
    const ev: AiEvent[] = [];
    if (text.length > 0) {
      text += "\n";
      ev.push({ type: "text", text: "\n" });
    }
    for (const raw of h.markers) ev.push(flag("malformed_marker", raw, text.length));
    ev.push({ type: "section", seq: ++seq, id: h.id, title: h.title, at: text.length });
    return ev;
  };

  /** Feeds text through the heading filter (when on) and the marker parser, in order. */
  const feed = (chunk: string): AiEvent[] => {
    if (!headings) return toEvents(parser.push(chunk));
    const ev: AiEvent[] = [];
    for (const item of headings.push(chunk)) ev.push(...(item.type === "text" ? toEvents(parser.push(item.text)) : heading(item.line)));
    return mergeText(ev);
  };

  /** Statements that are final: reference flags, then the statement with its checks (plan 8.3). */
  const statements = (final: boolean): AiEvent[] => {
    const ev: AiEvent[] = [];
    const segs = segmentAnswer(text, groupMarkers(text, marks), final);
    while (emitted < segs.length && (final || segs[emitted].closed)) {
      const s = segs[emitted++];
      const body = text.slice(s.from, s.to);
      ev.push(...refFlags(body, s.from));
      const entries = [...new Set(s.markers)].map((m) => manifest.get(m)).filter((e): e is ManifestEntry => !!e);
      const others = [...manifest.values()].filter((e) => !entries.includes(e));
      const checks = s.markers.length > 0 ? checkStatement(body, entries, others) : [];
      ev.push({ type: "statement", seq: ++seq, from: s.from, to: s.to, cls: s.cls, markers: [...s.markers], sentences: s.sentences, ...(s.mayStateFact ? { mayStateFact: true } : {}), ...(checks.length ? { checks } : {}) });
    }
    return ev;
  };

  /** Flags references in sentences that are FINISHED, as they finish (per sentence, not per statement; plan 8.4). */
  const sweep = (final: boolean): AiEvent[] => {
    const upTo = finishedLength(text, final);
    if (upTo <= swept) return [];
    const from = Math.max(0, swept - 80); // a little overlap; duplicates are dropped by key
    swept = upTo;
    return refFlags(text.slice(from, upTo), from);
  };

  return {
    push: (chunk) => {
      const ev = feed(chunk);
      ev.push(...sweep(false));
      ev.push(...statements(false));
      return ev;
    },
    end: (opts) => {
      const complete = opts?.complete !== false;
      headings?.end();
      const ev = toEvents(parser.end());
      ev.push(...sweep(complete));
      ev.push(...statements(complete));
      // A reference in an unfinished sentence is never flagged (AC13): the sweep covers finished sentences only, and a
      // complete answer's sweep covers the whole text.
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

/* ---------- reference-like text the model wrote itself (moved to grounding/references.ts in M4-C so the sentence module can share it) ---------- */

export { findFreeTextReferences } from "./grounding/references";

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
