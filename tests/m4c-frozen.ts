/**
 * FROZEN copy of the M4-C (commit d7063e0, unchanged in 663063d) conversation validators and a real M4-C message shape
 * (M4-D, phase S0, decision D10). Never edit this file to follow later changes: it exists to prove that M4-D data (a message with
 * extra optional fields) is still accepted by the validators an M4-C build shipped with, and that M4-C data stays accepted by the
 * current validators (schema version 1). Same method as tests/m4b-frozen.ts.
 */

const QUOTE_SNAPSHOT_CHARS = 500;
const PASSAGE_SNAPSHOT_CHARS = 1200;
const SOURCE_TITLE_MAX_STORED = 600;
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

const CLASSES = new Set(["source_quotation", "captured_finding", "captured_statistic", "user_paraphrase", "user_note", "pdf_text", "source_details", "user_draft", "user_selection", "evidence_unclassified"]);
const STATEMENT_CLASSES = new Set(["cited", "cited_group", "interpretation", "uncited"]);
const CHECK_CODES = new Set(["quote_in_cited", "quote_in_other", "quote_not_found", "figure_in_cited", "figure_not_found"]);
const optStr = (v: unknown, max = 600) => v === undefined || (isStr(v) && v.length <= max);
const optCls = (v: unknown) => v === undefined || (isStr(v) && CLASSES.has(v));
const optInt = (v: unknown) => v === undefined || (Number.isInteger(v) && (v as number) >= 0);

const validPassage = (p: unknown): boolean =>
  isObj(p) &&
  isStr(p.marker) &&
  KINDS.has(p.kind as string) &&
  isStr(p.label) &&
  validRef(p.ref) &&
  isStr(p.quote) &&
  p.quote.length <= QUOTE_SNAPSHOT_CHARS &&
  optCls(p.cls) &&
  optStr(p.passage, PASSAGE_SNAPSHOT_CHARS) &&
  optStr(p.fp, 32) &&
  optStr(p.fieldFp, 32) &&
  optStr(p.sourceTitle, SOURCE_TITLE_MAX_STORED) &&
  optStr(p.fileHash, 128);

const validStatement = (s: unknown): boolean =>
  isObj(s) &&
  Number.isInteger(s.from) &&
  Number.isInteger(s.to) &&
  (s.from as number) >= 0 &&
  (s.to as number) >= (s.from as number) &&
  isStr(s.cls) &&
  STATEMENT_CLASSES.has(s.cls) &&
  Array.isArray(s.markers) &&
  s.markers.every(isStr) &&
  Number.isInteger(s.sentences) &&
  (s.mayStateFact === undefined || typeof s.mayStateFact === "boolean") &&
  (s.checks === undefined ||
    (Array.isArray(s.checks) && s.checks.every((c) => isObj(c) && isStr(c.code) && CHECK_CODES.has(c.code) && isStr(c.text) && (c.marker === undefined || isStr(c.marker)))));

const validRetrieval = (v: unknown) => v === undefined || (isObj(v) && (v.noResearchMatched === undefined || typeof v.noResearchMatched === "boolean") && optInt(v.omitted) && optInt(v.pdfsWithoutText));

function validContext(v: unknown): boolean {
  if (v === undefined) return true;
  if (!isObj(v) || !isNum(v.passages) || !isNum(v.omitted)) return false;
  if (v.report === undefined) return true;
  const r = v.report;
  return isObj(r) && Array.isArray(r.sent) && r.sent.every(validPassage) && isNum(r.omitted) && isNum(r.historyTurns) && isObj(r.skipped) && optInt(r.promptVersion) && validRetrieval(r.retrievalNote);
}

export function m4cValidMessage(v: unknown): boolean {
  if (!isObj(v)) return false;
  if (!isStr(v.id) || (v.role !== "user" && v.role !== "assistant") || !isStr(v.text) || !STATUSES.has(v.status as string) || !isNum(v.createdAt)) return false;
  if (v.origin !== undefined && v.origin !== "ai" && v.origin !== "local") return false;
  if (!validContext(v.context)) return false;
  if (!Array.isArray(v.citations)) return false;
  if (v.statements !== undefined && !(Array.isArray(v.statements) && v.statements.every(validStatement))) return false;
  return v.citations.every(
    (c) =>
      isObj(c) &&
      isStr(c.marker) &&
      KINDS.has(c.kind as string) &&
      validRef(c.ref) &&
      isStr(c.label) &&
      isNum(c.at) &&
      isStr(c.quote) &&
      c.quote.length <= QUOTE_SNAPSHOT_CHARS &&
      optInt(c.from) &&
      optStr(c.passage, PASSAGE_SNAPSHOT_CHARS) &&
      optCls(c.cls) &&
      optStr(c.fp, 32) &&
      optStr(c.fieldFp, 32) &&
      optStr(c.sourceTitle, SOURCE_TITLE_MAX_STORED) &&
      optStr(c.fileHash, 128),
  );
}

export function m4cValidConversation(v: unknown): boolean {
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
    v.messages.every(m4cValidMessage) &&
    new Set(v.messages.map((m) => (m as { id: string }).id)).size === v.messages.length
  );
}

/** An answer exactly as M4-C stored it: statements with checks, class and fingerprints on citations, the longer passage, prompt version and retrieval note. */
export const M4C_ANSWER = {
  id: "m-m4c-1",
  role: "assistant" as const,
  origin: "ai" as const,
  text: 'Attention scales quadratically with length. The authors say "neural language models generalise" in 2003.',
  citations: [
    {
      marker: "P1",
      kind: "pdf" as const,
      ref: { sourceId: "S1", fileId: "pdf-a", page: 4 },
      label: "Vaswani (2017), PDF page 4",
      at: 43,
      from: 0,
      quote: "Attention scales quadratically.",
      passage: "Attention scales quadratically with sequence length, which limits context size.",
      cls: "pdf_text" as const,
      fp: "1a2b3c4d5e6f7",
      fieldFp: "7f6e5d4c3b2a1",
      sourceTitle: "Attention is all you need",
      fileHash: "hash-pdf-a",
    },
    {
      marker: "P2",
      kind: "evidence" as const,
      ref: { sourceId: "S2", evidenceId: "ev-1" },
      label: "Bengio (2003), p. 12",
      at: 103,
      from: 44,
      quote: "Neural language models generalise.",
      passage: "Neural language models generalise.",
      cls: "source_quotation" as const,
      fp: "aa11bb22cc33d",
      fieldFp: "dd44ee55ff66a",
      sourceTitle: "A neural probabilistic language model",
    },
  ],
  statements: [
    { from: 0, to: 43, cls: "cited" as const, markers: ["P1"], sentences: 1 },
    { from: 44, to: 103, cls: "cited" as const, markers: ["P2"], sentences: 1, mayStateFact: true, checks: [{ code: "quote_in_cited" as const, text: "Quotation found in the cited passage.", marker: "P2" }] },
  ],
  status: "complete" as const,
  scope: "document" as const,
  context: {
    passages: 2,
    omitted: 0,
    report: {
      scope: "document" as const,
      sent: [
        { marker: "P1", kind: "pdf" as const, label: "Vaswani (2017), PDF page 4", ref: { sourceId: "S1", fileId: "pdf-a", page: 4 }, quote: "Attention scales quadratically.", cls: "pdf_text" as const, fp: "1a2b3c4d5e6f7", fieldFp: "7f6e5d4c3b2a1", sourceTitle: "Attention is all you need", fileHash: "hash-pdf-a" },
        { marker: "P2", kind: "evidence" as const, label: "Bengio (2003), p. 12", ref: { sourceId: "S2", evidenceId: "ev-1" }, quote: "Neural language models generalise.", cls: "source_quotation" as const, fp: "aa11bb22cc33d", fieldFp: "dd44ee55ff66a", sourceTitle: "A neural probabilistic language model" },
      ],
      omitted: 0,
      anchors: 0,
      historyTurns: 0,
      selectionShortened: false,
      emptyDocument: false,
      researchMatched: true,
      pdfLibrary: "ready" as const,
      estimatedInputTokens: 950,
      skipped: { pdfsWithoutText: 0, pdfsOfDeletedSources: 0, evidenceOfMissingSources: 0, deletedSources: 0, pdfsNotSearched: 0, outsideProject: { sources: 0, evidence: 0, files: 0 }, duplicates: 0 },
      promptVersion: 2,
      retrievalNote: { omitted: 1 },
    },
  },
  usage: { inputTokens: 950, outputTokens: 60, estimated: false },
  model: "openai/gpt-oss-120b",
  createdAt: 1_700_000_100_000,
};
