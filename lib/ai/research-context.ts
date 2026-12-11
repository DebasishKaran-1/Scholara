import { citedSourceIds } from "../citations";
import { findDocument } from "../documents";
import type { Project, SourceId } from "../types";
import { type Budget, CHARS_PER_TOKEN, DEFAULT_BUDGET, ESTIMATE_MARGIN, estimateTokens } from "./budget";
import { packContext } from "./context";
import { type ContextReport, type ContextSkipped, clampTitle, PASSAGE_SNAPSHOT_CHARS, quoteSnapshot, type StoredPassage } from "./conversation";
import { fingerprint } from "./grounding/fingerprint";
import { PROMPT_VERSION } from "./prompt";
import { documentParagraphs } from "./document-text";
import { formatPassage } from "./prompt";
import { type Candidate, collectCandidates, type ResearchSnapshot, splitPassage } from "./retrieval/collect";
import { rankHybrid } from "./rag/rank-hybrid";
import type { SemanticRanker } from "./rag/semantic";
import type { Ranked } from "./retrieval/rank";
import { type ChatRequestBody, type ChatScope, type HistoryTurn, isEvidenceKind, type RetrievalNote } from "./types";

/**
 * Builds the research context for one question (M4-B, docs/M4-B-plan.md §3–§4). Pure apart from reading PDF text
 * through the snapshot's `readPages`; never writes to any store. Called for every question: there is no context cache,
 * so nothing stale can be reused (§6).
 *
 * Steps, each reusing the M4-A modules:
 *   0. Project boundary: only the active project's documents and the research that belongs to them (below).
 *   1. collectCandidates (M4-A) on the bounded snapshot, with the selection capped (never silently dropped).
 *   2. Anchors: the active document's outline and opening paragraphs, so "summarise this document" has material.
 *   3. rankHybrid: the M4-A keyword ranking (previous question as a half-weight secondary query, for follow-ups), fused with
 *      semantic similarity when the user has switched semantic search on (M5); otherwise exactly the keyword ranking.
 *   4. Duplicate removal and a per-file / per-source cap, so one long PDF cannot fill the budget.
 *   5. packContext (M4-A) to the free-tier input budget.
 *
 * Strict project boundary. Scholara's library (sources, evidence, PDFs) is global, so "belongs to the project" is
 * defined by the project's own documents:
 *   - a source belongs if it is attached to, or cited in, any document of the active project, or is the source of
 *     evidence linked to one of them;
 *   - evidence belongs if it is linked to a project document or comes from a source that belongs;
 *   - a PDF belongs if its source belongs.
 * Documents of other projects, and library records used by no document of this project, are never collected. They are
 * only counted, so the user can see why something was not searched.
 */

export const SELECTION_SHARE = 0.3;
export const ANCHOR_SHARE = 0.15;
export const MAX_PDF_PIECES_PER_FILE = 3;
export const MAX_PASSAGES_PER_SOURCE = 4;
/** An evidence excerpt shorter than this does not suppress the PDF page text it came from (too little to be sure). */
const MIN_DEDUPE_EXCERPT = 20;

export type PdfLibraryState = "ready" | "loading" | "unavailable";

export interface ContextRequest {
  question: string;
  scope: ChatScope;
  /** The whole workspace, unfiltered; the project boundary is applied here. */
  snapshot: ResearchSnapshot;
  pdfLibrary: PdfLibraryState;
  /** The full selected text (not the 280-character display copy). Used in "selection" scope only. */
  selection?: string;
  history?: readonly HistoryTurn[];
  /** The previous user question in this conversation, for follow-up retrieval. */
  previousQuestion?: string;
  budget?: Budget;
  /** M5: semantic similarity fused with the keyword ranking. Absent or unavailable: the keyword ranking alone, exactly as in M4. */
  semantic?: SemanticRanker;
}

export interface BuiltContext {
  body: ChatRequestBody;
  report: ContextReport;
  /** No passages and no history: nothing worth sending to the AI (B-D3). */
  nothingToSend: boolean;
}

/* ---------- 0. project boundary ---------- */

export interface Bounded {
  snapshot: ResearchSnapshot;
  project?: Project;
  outside: ContextSkipped["outsideProject"];
}

export function applyProjectBoundary(snap: ResearchSnapshot): Bounded {
  const active = findDocument(snap.projects, snap.activeDocId);
  const liveSources = snap.sources.filter((s) => s.deletedAt === undefined);
  if (!active) {
    return {
      snapshot: { ...snap, projects: [], sources: [], attachments: [], evidence: [], evidenceLinks: [], files: [], readPages: async () => undefined },
      outside: { sources: liveSources.length, evidence: snap.evidence.length, files: snap.files.length },
    };
  }
  const project = active.project;
  const docIds = new Set(project.documents.map((d) => d.id));
  const html = (id: string, saved: string) => snap.html?.[id] ?? saved;

  const inSources = new Set<SourceId>();
  for (const a of snap.attachments) if (docIds.has(a.documentId)) inSources.add(a.sourceId);
  for (const d of project.documents) for (const id of citedSourceIds(html(d.id, d.content))) inSources.add(id);
  const links = snap.evidenceLinks.filter((l) => docIds.has(l.documentId));
  const linked = new Set(links.map((l) => l.evidenceId));
  for (const e of snap.evidence) if (linked.has(e.id)) inSources.add(e.sourceId);

  const evidence = snap.evidence.filter((e) => linked.has(e.id) || inSources.has(e.sourceId));
  const files = snap.files.filter((f) => inSources.has(f.sourceId));
  const fileIds = new Set(files.map((f) => f.id));
  const sources = snap.sources.filter((s) => inSources.has(s.id));
  return {
    project,
    snapshot: {
      ...snap,
      projects: [project],
      html: snap.html ? Object.fromEntries(Object.entries(snap.html).filter(([id]) => docIds.has(id))) : undefined,
      sources,
      attachments: snap.attachments.filter((a) => docIds.has(a.documentId)),
      evidence,
      evidenceLinks: links,
      files,
      // Defence in depth: a file outside the project can never be read, whatever asks for it.
      readPages: (id) => (fileIds.has(id) ? snap.readPages(id) : Promise.resolve(undefined)),
    },
    outside: {
      sources: liveSources.filter((s) => !inSources.has(s.id)).length,
      evidence: snap.evidence.length - evidence.length,
      files: snap.files.length - files.length,
    },
  };
}

/* ---------- 1. selection cap ---------- */

/** Characters that fit in `tokens` under the conservative estimate. */
const charsFor = (tokens: number) => Math.floor((tokens * CHARS_PER_TOKEN) / (1 + ESTIMATE_MARGIN));

/** Shortens text to at most `maxChars`, preferring a sentence end, then a word break. */
export function shortenText(text: string, maxChars: number): { text: string; shortened: boolean } {
  const t = text.trim();
  if (t.length <= maxChars) return { text: t, shortened: false };
  const cut = t.slice(0, Math.max(0, maxChars - 1));
  const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  const end = sentence > maxChars * 0.5 ? sentence + 1 : cut.lastIndexOf(" ") > maxChars * 0.5 ? cut.lastIndexOf(" ") : cut.length;
  return { text: `${t.slice(0, end).trim()}…`, shortened: true };
}

/* ---------- 2. anchors ---------- */

const passageCost = (c: Pick<Candidate, "kind" | "cls" | "label" | "text">, n: number) => estimateTokens(formatPassage({ marker: `P${n}`, kind: c.kind, cls: c.cls, label: c.label, text: c.text })) + 2;

/** The active document's outline and the first paragraph under each heading, in order, within `maxTokens`. */
export function anchorPassages(snap: ResearchSnapshot, maxTokens: number): Candidate[] {
  const active = findDocument(snap.projects, snap.activeDocId);
  if (!active) return [];
  const d = active.doc;
  const byId = new Map(snap.sources.map((s) => [s.id, s]));
  const paragraphs = documentParagraphs(snap.html?.[d.id] ?? d.content, (id) => byId.get(id));
  const out: Candidate[] = [];
  let used = 0;
  const add = (c: Candidate) => {
    const cost = passageCost(c, out.length + 1);
    if (used + cost > maxTokens) return false;
    out.push(c);
    used += cost;
    return true;
  };
  const headings = paragraphs.filter((p) => p.isHeading).map((p) => p.text);
  if (headings.length > 0) {
    const outline = shortenText(`Headings: ${headings.join(" · ")}`, charsFor(maxTokens / 3)).text;
    add({ kind: "draft", cls: "user_draft", label: `Your draft “${d.title}”, outline`, text: outline, ref: { documentId: d.id }, pinned: true });
  }
  const seen = new Set<string>();
  for (const p of paragraphs) {
    if (p.isHeading) continue;
    const key = p.heading ?? "";
    if (seen.has(key)) continue;
    seen.add(key);
    const text = splitPassage(p.text)[0];
    if (!text) continue;
    if (!add({ kind: "draft", cls: "user_draft", label: `Your draft “${d.title}”${p.heading ? `, ${p.heading}` : ""}`, text, ref: { documentId: d.id }, pinned: true })) break;
  }
  return out;
}

/* ---------- 4. duplicates and diversity ---------- */

const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Removes passages whose text is already included, and PDF page text that contains an evidence excerpt captured from
 * the same page (the evidence is kept: it is the user's chosen passage). Then moves passages beyond the per-file and
 * per-source caps to the end, so they are used only if budget remains after everything else.
 */
export function diversify<T extends Candidate>(ranked: readonly Ranked<T>[]): { list: Ranked<T>[]; duplicates: number } {
  const excerptsByPage = new Map<string, string[]>();
  for (const { item } of ranked) {
    if (item.kind !== "evidence" || item.ref.fileId === undefined || item.ref.page === undefined) continue;
    const n = norm(item.text);
    if (n.length < MIN_DEDUPE_EXCERPT) continue;
    const key = `${item.ref.fileId}:${item.ref.page}`;
    excerptsByPage.set(key, [...(excerptsByPage.get(key) ?? []), n]);
  }
  const seen = new Set<string>();
  const perFile = new Map<string, number>();
  const perSource = new Map<string, number>();
  const main: Ranked<T>[] = [];
  const tail: Ranked<T>[] = [];
  let duplicates = 0;
  for (const r of ranked) {
    const { item } = r;
    const n = norm(item.text);
    if (!n) continue;
    if (seen.has(n)) {
      duplicates++;
      continue;
    }
    if (item.kind === "pdf" && item.ref.fileId !== undefined && item.ref.page !== undefined) {
      const ex = excerptsByPage.get(`${item.ref.fileId}:${item.ref.page}`);
      if (ex?.some((e) => n.includes(e))) {
        duplicates++;
        continue;
      }
    }
    seen.add(n);
    let over = false;
    if (item.kind === "pdf" && item.ref.fileId !== undefined) {
      const c = (perFile.get(item.ref.fileId) ?? 0) + 1;
      perFile.set(item.ref.fileId, c);
      if (c > MAX_PDF_PIECES_PER_FILE) over = true;
    }
    // PDF text is limited per file (above). The per-source cap is for evidence, notes and source details, so a long
    // PDF never pushes the user's own chosen evidence of that source behind its page text.
    else if (!item.pinned && item.ref.sourceId !== undefined) {
      const c = (perSource.get(item.ref.sourceId) ?? 0) + 1;
      perSource.set(item.ref.sourceId, c);
      if (c > MAX_PASSAGES_PER_SOURCE) over = true;
    }
    (over ? tail : main).push(r);
  }
  return { list: [...main, ...tail], duplicates };
}

/* ---------- the whole pipeline ---------- */

export async function buildResearchContext(req: ContextRequest): Promise<BuiltContext> {
  const budget = req.budget ?? DEFAULT_BUDGET;
  const bounded = applyProjectBoundary(req.snapshot);
  const pdfReady = req.pdfLibrary === "ready";
  const pdfsNotSearched = pdfReady ? 0 : bounded.snapshot.files.length;
  const snap: ResearchSnapshot = pdfReady ? bounded.snapshot : { ...bounded.snapshot, files: [] };
  const active = findDocument(snap.projects, snap.activeDocId);

  // 1. Collect, with the selection capped to its share of the budget.
  let selectionShortened = false;
  let selection: string | undefined;
  if (req.scope === "selection" && req.selection?.trim()) {
    const s = shortenText(req.selection, charsFor(budget.maxInputTokens * SELECTION_SHARE));
    selection = s.text;
    selectionShortened = s.shortened;
  }
  const collected = await collectCandidates(snap, req.scope, selection);

  // 2. Anchors from the active document (document and project scope).
  const anchors = req.scope === "selection" ? [] : anchorPassages(snap, Math.floor(budget.maxInputTokens * ANCHOR_SHARE));

  // 3. Rank: the pinned selection first, then the anchors, then everything else by relevance.
  const ranked = await rankHybrid(req.question, collected.candidates, {
    ...(req.previousQuestion?.trim() ? { secondaryQuery: req.previousQuestion } : {}),
    ...(req.semantic && bounded.project ? { semantic: req.semantic, projectId: bounded.project.id } : {}),
  });
  const pinned = ranked.filter((r) => r.item.pinned);
  const rest = ranked.filter((r) => !r.item.pinned);
  const ordered: Ranked<Candidate>[] = [...pinned, ...anchors.map((item) => ({ item, score: 0 })), ...rest];

  // 4. Duplicates and diversity.
  const { list, duplicates } = diversify(ordered);

  // 5. Pack to the budget (history is trimmed to its share inside).
  const packed = packContext({ question: req.question, scope: req.scope, ranked: list, history: req.history, budget });
  const body = packed.body;

  // Client-only references (never sent): the whole record field, source title and PDF hash, for fingerprints (plan 6.3).
  const byKey = new Map<string, Candidate>();
  for (const { item } of list) byKey.set(`${item.label}\n${item.text}`, item);
  const researchMatched = body.passages.some((p) => isEvidenceKind(p.kind));
  const retrieval: RetrievalNote = {
    ...(researchMatched ? {} : { noResearchMatched: true }),
    ...(packed.omitted > 0 ? { omitted: packed.omitted } : {}),
    ...(collected.skipped.pdfsWithoutText > 0 ? { pdfsWithoutText: collected.skipped.pdfsWithoutText } : {}),
  };
  const hasNote = Object.keys(retrieval).length > 0;
  if (hasNote) body.retrieval = retrieval;

  const anchorKeys = new Set(anchors.map((a) => `${a.label}\n${a.text}`));
  const sent: StoredPassage[] = body.passages.map((p, i) => {
    const c = byKey.get(`${p.label}\n${p.text}`);
    return {
      marker: `P${i + 1}`,
      kind: p.kind,
      ...(p.cls ? { cls: p.cls } : {}),
      label: p.label,
      ref: { ...p.ref },
      quote: quoteSnapshot(p.text),
      passage: quoteSnapshot(p.text.length > PASSAGE_SNAPSHOT_CHARS ? p.text.slice(0, PASSAGE_SNAPSHOT_CHARS) : p.text),
      fp: fingerprint(p.text),
      ...(c?.field ? { fieldFp: fingerprint(c.field) } : {}),
      ...(c?.sourceTitle ? { sourceTitle: clampTitle(c.sourceTitle) } : {}),
      ...(c?.fileHash ? { fileHash: c.fileHash } : {}),
    };
  });
  const emptyDocument = !!active && documentParagraphs(snap.html?.[active.doc.id] ?? active.doc.content, () => undefined).length === 0;

  const report: ContextReport = {
    scope: req.scope,
    ...(bounded.project ? { projectId: bounded.project.id } : {}),
    ...(active ? { documentId: active.doc.id } : {}),
    sent,
    omitted: packed.omitted,
    anchors: body.passages.filter((p) => anchorKeys.has(`${p.label}\n${p.text}`)).length,
    historyTurns: body.history.length,
    selectionShortened,
    emptyDocument,
    researchMatched,
    pdfLibrary: req.pdfLibrary,
    estimatedInputTokens: packed.estimatedInputTokens,
    skipped: { ...collected.skipped, pdfsNotSearched, outsideProject: bounded.outside, duplicates },
    promptVersion: PROMPT_VERSION,
    ...(hasNote ? { retrievalNote: retrieval } : {}),
  };
  return { body, report, nothingToSend: body.passages.length === 0 && body.history.length === 0 };
}
