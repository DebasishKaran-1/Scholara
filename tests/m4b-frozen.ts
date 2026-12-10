/**
 * FROZEN copy of the M4-B (commit 260155c) conversation validators and a real M4-B message shape (M4-C, phase C0).
 * Never edit this file to follow later changes: it exists to prove that M4-C data is still accepted by the validators an
 * M4-B build shipped with, and that M4-B data is still accepted by the current validators (decision C-D9, schema version 1).
 */

const QUOTE_SNAPSHOT_CHARS = 500;
const SCHEMA_VERSION = 1;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const KINDS = new Set(["pdf", "evidence", "source", "draft", "note", "selection"]);
const STATUSES = new Set(["complete", "stopped", "incomplete", "error"]);

function validRef(v: unknown): boolean {
  if (!isObj(v)) return false;
  for (const k of ["sourceId", "evidenceId", "fileId", "documentId"]) if (v[k] !== undefined && !isStr(v[k])) return false;
  return v.page === undefined || (Number.isInteger(v.page) && (v.page as number) >= 1);
}

const validPassage = (p: unknown): boolean =>
  isObj(p) && isStr(p.marker) && KINDS.has(p.kind as string) && isStr(p.label) && validRef(p.ref) && isStr(p.quote) && p.quote.length <= QUOTE_SNAPSHOT_CHARS;

function validContext(v: unknown): boolean {
  if (v === undefined) return true;
  if (!isObj(v) || !isNum(v.passages) || !isNum(v.omitted)) return false;
  if (v.report === undefined) return true;
  const r = v.report;
  return isObj(r) && Array.isArray(r.sent) && r.sent.every(validPassage) && isNum(r.omitted) && isNum(r.historyTurns) && isObj(r.skipped);
}

export function m4bValidMessage(v: unknown): boolean {
  if (!isObj(v)) return false;
  if (!isStr(v.id) || (v.role !== "user" && v.role !== "assistant") || !isStr(v.text) || !STATUSES.has(v.status as string) || !isNum(v.createdAt)) return false;
  if (v.origin !== undefined && v.origin !== "ai" && v.origin !== "local") return false;
  if (!validContext(v.context)) return false;
  if (!Array.isArray(v.citations)) return false;
  return v.citations.every(
    (c) => isObj(c) && isStr(c.marker) && KINDS.has(c.kind as string) && validRef(c.ref) && isStr(c.label) && isNum(c.at) && isStr(c.quote) && c.quote.length <= QUOTE_SNAPSHOT_CHARS,
  );
}

export function m4bValidConversation(v: unknown): boolean {
  if (!isObj(v)) return false;
  return (
    isStr(v.id) &&
    v.schemaVersion === SCHEMA_VERSION &&
    isStr(v.projectId) &&
    (v.documentId === undefined || isStr(v.documentId)) &&
    isStr(v.title) &&
    isNum(v.createdAt) &&
    isNum(v.updatedAt) &&
    Array.isArray(v.messages) &&
    v.messages.every(m4bValidMessage) &&
    new Set(v.messages.map((m) => (m as { id: string }).id)).size === v.messages.length
  );
}

/** An answer exactly as M4-B stored it: kind-based citations, 500-character snapshots, no statements, no class. */
export const M4B_ANSWER = {
  id: "m-legacy-1",
  role: "assistant" as const,
  origin: "ai" as const,
  text: "Attention scales quadratically with length. A second point follows.",
  citations: [
    { marker: "P1", kind: "pdf" as const, ref: { sourceId: "S1", fileId: "pdf-a", page: 4 }, label: "Vaswani (2017), PDF page 4", at: 43, quote: "Attention scales quadratically." },
    { marker: "P2", kind: "evidence" as const, ref: { sourceId: "S2", evidenceId: "ev-1" }, label: "Bengio (2003), p. 12", at: 67, quote: "Neural language models generalise." },
  ],
  flags: [{ reason: "free_text_reference" as const, raw: "(Smith, 2020)", at: 20 }],
  status: "complete" as const,
  scope: "document" as const,
  context: {
    passages: 2,
    omitted: 1,
    report: {
      scope: "document" as const,
      sent: [
        { marker: "P1", kind: "pdf" as const, label: "Vaswani (2017), PDF page 4", ref: { sourceId: "S1", fileId: "pdf-a", page: 4 }, quote: "Attention scales quadratically." },
        { marker: "P2", kind: "evidence" as const, label: "Bengio (2003), p. 12", ref: { sourceId: "S2", evidenceId: "ev-1" }, quote: "Neural language models generalise." },
      ],
      omitted: 1,
      anchors: 0,
      historyTurns: 0,
      selectionShortened: false,
      emptyDocument: false,
      researchMatched: true,
      pdfLibrary: "ready" as const,
      estimatedInputTokens: 900,
      skipped: { pdfsWithoutText: 0, pdfsOfDeletedSources: 0, evidenceOfMissingSources: 0, deletedSources: 0, pdfsNotSearched: 0, outsideProject: { sources: 0, evidence: 0, files: 0 }, duplicates: 0 },
    },
  },
  usage: { inputTokens: 900, outputTokens: 40, estimated: false },
  model: "openai/gpt-oss-20b",
  createdAt: 1_700_000_000_000,
};
