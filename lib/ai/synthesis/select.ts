import type { PdfLibraryState } from "../research-context";
import { applyProjectBoundary, MAX_PDF_PIECES_PER_FILE } from "../research-context";
import { DEFAULT_BUDGET, type Budget, MAX_PASSAGES } from "../budget";
import { packContext } from "../context";
import { MAX_SYNTHESIS_FOCUS } from "../conversation";
import type { PassageClass, ChatRequestBody, ContextPassage, RetrievalNote } from "../types";
import type { ContextSkipped } from "../conversation";
import { collectCandidates, type Candidate, type ResearchSnapshot } from "../retrieval/collect";
import { rankPassages, type Ranked } from "../retrieval/rank";
import type { SourceId } from "../../types";

/**
 * Evidence selection for a synthesis (M4-D plan section 5, decisions D1, D2, D8). Pure, deterministic and browser-side:
 * no network, no embeddings, no writes. The user selects 2 to 8 sources; each gets a fair share of the passage budget.
 *
 * Steps (plan 5.2): bound to the project → collect → keep eligible classes of the selected sources → order inside each
 * source → per-source cap → round-robin across sources → pack → regroup by source. Passages are regrouped *before* the
 * request body is built so that markers [P1]… run source by source.
 */

export const MIN_SYNTHESIS_SOURCES = 2;
export const MAX_SYNTHESIS_SOURCES = 8;
/** A synthesis wants breadth: 8 sources × 3 passages = 24, within MAX_PASSAGES. */
export const MAX_PASSAGES_PER_SOURCE_SYNTHESIS = 3;
/** The fixed text of a synthesis turn (plan 9.3): both the stored user message and the request question. Never empty. */
export const synthesisQuestion = (sources: number, focus?: string): string => {
  const f = focus?.replace(/\s+/g, " ").trim().slice(0, MAX_SYNTHESIS_FOCUS);
  return `Synthesize the passages from ${sources} source${sources === 1 ? "" : "s"}.${f ? ` Focus: ${f}` : ""}`;
};

/** D8: source text and captured records only. Drafts and selections are never sent; notes and paraphrases are off by default. */
export const SYNTHESIS_CLASSES: ReadonlySet<PassageClass> = new Set<PassageClass>([
  "source_quotation",
  "captured_finding",
  "captured_statistic",
  "evidence_unclassified",
  "source_details",
  "pdf_text",
]);

/** Captured records in the order a synthesis prefers them (plan 5.2 step 3). */
const CAPTURED_ORDER: readonly PassageClass[] = ["captured_finding", "captured_statistic", "source_quotation", "evidence_unclassified"];

export interface SynthesisRequest {
  /** The whole workspace, unfiltered; the project boundary is applied here. */
  snapshot: ResearchSnapshot;
  pdfLibrary: PdfLibraryState;
  /** Selected source ids. Duplicates are ignored. */
  sourceIds: readonly SourceId[];
  /** Optional focus; ranks passages inside each source. */
  focus?: string;
  budget?: Budget;
}

export interface SourceSelectionStat {
  sourceId: SourceId;
  /** Eligible passages the source had after de-duplication and the per-source cap. */
  eligible: number;
  /** Passages of this source in the request. */
  included: number;
}

export type SelectionFailure = "too_few_sources" | "too_many_sources";

export interface SynthesisSelection {
  ok: true;
  body: ChatRequestBody;
  /** The sent candidates, aligned with `body.passages` (client-only fields intact, for fingerprints). */
  candidates: Candidate[];
  estimatedInputTokens: number;
  sources: SourceSelectionStat[];
  counts: { sourcesSelected: number; sourcesWithoutText: number; sourcesOmittedForBudget: number; omitted: number };
  /** Selected ids that are not sources of this project (never read, never sent). */
  ignoredSourceIds: SourceId[];
  /** The same counts a chat report carries, so the stored report has the same shape. */
  skipped: ContextSkipped;
  projectId?: string;
  documentId?: string;
}

export type SynthesisSelectResult = SynthesisSelection | { ok: false; reason: SelectionFailure; selected: number };

const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

const rankOf = (cls: PassageClass | undefined): number => {
  const i = CAPTURED_ORDER.indexOf(cls as PassageClass);
  return i >= 0 ? i : cls === "source_details" ? CAPTURED_ORDER.length : CAPTURED_ORDER.length + 1;
};

/**
 * Candidates of one source, best first. Duplicate text is dropped. PDF page text is kept at most MAX_PDF_PIECES_PER_FILE
 * per file, and, with no focus, only when the source has no captured evidence (the user's own capture wins).
 */
function orderWithinSource(items: readonly Candidate[], createdAt: ReadonlyMap<string, number>, focus: string | undefined): Candidate[] {
  const seen = new Set<string>();
  const unique: Candidate[] = [];
  for (const c of items) {
    const n = norm(c.text);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    unique.push(c);
  }
  const hasCaptured = unique.some((c) => c.kind === "evidence");
  let pool = unique;
  if (!focus?.trim() && hasCaptured) pool = unique.filter((c) => c.kind !== "pdf");

  // Stable sort: class order, then newest evidence first, then collection order.
  const byDefault = (list: readonly Candidate[]) =>
    list
      .map((c, i) => ({ c, i }))
      .sort((a, b) => {
        const d = rankOf(a.c.cls) - rankOf(b.c.cls);
        if (d !== 0) return d;
        const ta = a.c.ref.evidenceId ? (createdAt.get(a.c.ref.evidenceId) ?? 0) : 0;
        const tb = b.c.ref.evidenceId ? (createdAt.get(b.c.ref.evidenceId) ?? 0) : 0;
        return tb - ta || a.i - b.i;
      })
      .map((x) => x.c);
  let ordered: Candidate[];
  if (focus?.trim()) {
    // A focus ORDERS the passages of a source; it never removes one (the ranker drops non-matching passages, so those are
    // appended in default order). A source with usable text therefore never ends up with none because of the focus.
    const ranked = rankPassages(focus, pool).map((r) => r.item);
    const rankedSet = new Set(ranked);
    ordered = [...ranked, ...byDefault(pool.filter((c) => !rankedSet.has(c)))];
  } else {
    ordered = byDefault(pool);
  }
  const perFile = new Map<string, number>();
  const out: Candidate[] = [];
  for (const c of ordered) {
    if (c.kind === "pdf" && c.ref.fileId !== undefined) {
      const n = (perFile.get(c.ref.fileId) ?? 0) + 1;
      perFile.set(c.ref.fileId, n);
      if (n > MAX_PDF_PIECES_PER_FILE) continue;
    }
    out.push(c);
    if (out.length >= MAX_PASSAGES_PER_SOURCE_SYNTHESIS) break;
  }
  return out;
}

/** Rank 1 of every source, then rank 2 of every source, and so on (sources in the order the user listed them). */
export function roundRobin<T>(lists: readonly (readonly T[])[]): T[] {
  const out: T[] = [];
  const longest = lists.reduce((m, l) => Math.max(m, l.length), 0);
  for (let r = 0; r < longest; r++) for (const l of lists) if (r < l.length) out.push(l[r]);
  return out;
}

/**
 * Regroups included passages by source: sources in order of first appearance, passages inside a source in their packed
 * (rank) order. Stable; items without a source id keep their place relative to each other at the end.
 */
export function regroupBySource<T extends { ref: { sourceId?: string } }>(included: readonly T[]): T[] {
  const order: string[] = [];
  const groups = new Map<string, T[]>();
  const loose: T[] = [];
  for (const item of included) {
    const id = item.ref.sourceId;
    if (id === undefined) {
      loose.push(item);
      continue;
    }
    if (!groups.has(id)) {
      groups.set(id, []);
      order.push(id);
    }
    groups.get(id)!.push(item);
  }
  return [...order.flatMap((id) => groups.get(id)!), ...loose];
}

export async function selectForSynthesis(req: SynthesisRequest): Promise<SynthesisSelectResult> {
  const budget = req.budget ?? DEFAULT_BUDGET;
  const requested = [...new Set(req.sourceIds)];
  if (requested.length < MIN_SYNTHESIS_SOURCES) return { ok: false, reason: "too_few_sources", selected: requested.length };
  if (requested.length > MAX_SYNTHESIS_SOURCES) return { ok: false, reason: "too_many_sources", selected: requested.length };

  // 1. Bound to the project, then collect exactly as chat does.
  const bounded = applyProjectBoundary(req.snapshot);
  const live = new Set(bounded.snapshot.sources.filter((s) => s.deletedAt === undefined).map((s) => s.id));
  const selected = requested.filter((id) => live.has(id));
  const ignoredSourceIds = requested.filter((id) => !live.has(id));
  const pdfReady = req.pdfLibrary === "ready";
  const pdfsNotSearched = pdfReady ? 0 : bounded.snapshot.files.length;
  const snap: ResearchSnapshot = pdfReady ? bounded.snapshot : { ...bounded.snapshot, files: [] };
  const collected = await collectCandidates(snap, "project");

  // 2. Eligible classes of the selected sources only.
  const chosen = new Set<string>(selected);
  const bySource = new Map<string, Candidate[]>(selected.map((id) => [id, []]));
  for (const c of collected.candidates) {
    const id = c.ref.sourceId;
    if (id === undefined || !chosen.has(id)) continue;
    if (!c.cls || !SYNTHESIS_CLASSES.has(c.cls)) continue;
    bySource.get(id)!.push(c);
  }

  // 3–5. Order inside each source and cap.
  const focus = req.focus?.replace(/\s+/g, " ").trim().slice(0, MAX_SYNTHESIS_FOCUS) || undefined;
  const createdAt = new Map(snap.evidence.map((e) => [e.id as string, e.createdAt]));
  const perSource = selected.map((id) => orderWithinSource(bySource.get(id)!, createdAt, focus));

  // 6. Round-robin across sources.
  const ranked: Ranked<Candidate>[] = roundRobin(perSource).map((item) => ({ item, score: 0 }));

  // 7. Pack: greedy over the round-robin order, so every source gets its first passage before any gets a second.
  const question = synthesisQuestion(selected.length, focus);
  const packed = packContext({ question, scope: "project", ranked, history: [], budget, task: "synthesis" });

  // Map the packed passages back to their candidates (label + text identify a candidate within one request).
  const byKey = new Map<string, Candidate>();
  for (const { item } of ranked) byKey.set(`${item.label}\n${item.text}`, item);
  const pairs = packed.body.passages.map((p) => ({ p, c: byKey.get(`${p.label}\n${p.text}`)! }));

  // 8. Regroup by source before the request body is final.
  const regrouped = regroupBySource(pairs.map((x) => ({ ...x, ref: x.p.ref })));
  const passages: ContextPassage[] = regrouped.map((x) => x.p);
  const candidates = regrouped.map((x) => x.c);

  const includedBy = new Map<string, number>();
  for (const c of candidates) includedBy.set(c.ref.sourceId!, (includedBy.get(c.ref.sourceId!) ?? 0) + 1);
  const sources: SourceSelectionStat[] = selected.map((id, i) => ({ sourceId: id as SourceId, eligible: perSource[i].length, included: includedBy.get(id) ?? 0 }));
  const sourcesWithoutText = sources.filter((s) => s.eligible === 0).length;
  const sourcesOmittedForBudget = sources.filter((s) => s.eligible > 0 && s.included === 0).length;
  const omitted = ranked.length - passages.length;

  const note: RetrievalNote = {
    sourcesSelected: selected.length,
    ...(sourcesWithoutText > 0 ? { sourcesWithoutText } : {}),
    ...(sourcesOmittedForBudget > 0 ? { sourcesOmittedForBudget } : {}),
    ...(omitted > 0 ? { omitted } : {}),
    ...(collected.skipped.pdfsWithoutText > 0 ? { pdfsWithoutText: collected.skipped.pdfsWithoutText } : {}),
  };
  const body: ChatRequestBody = { ...packed.body, passages, omitted, retrieval: note, task: "synthesis" };
  if (passages.length > MAX_PASSAGES) throw new Error("synthesis exceeded MAX_PASSAGES");

  return {
    ok: true,
    body,
    candidates,
    estimatedInputTokens: packed.estimatedInputTokens,
    sources,
    counts: { sourcesSelected: selected.length, sourcesWithoutText, sourcesOmittedForBudget, omitted },
    ignoredSourceIds: ignoredSourceIds as SourceId[],
    skipped: { ...collected.skipped, pdfsNotSearched, outsideProject: bounded.outside, duplicates: 0 },
    ...(bounded.project ? { projectId: bounded.project.id } : {}),
    ...(req.snapshot.activeDocId && bounded.project ? { documentId: req.snapshot.activeDocId } : {}),
  };
}

/* ---------- the picker: which project sources can be selected ---------- */

export interface SourceOption {
  id: SourceId;
  /** "Lovelace (2020)" style label. */
  label: string;
  title: string;
  /** Passages this source could contribute (eligible classes, before the per-source cap). */
  usablePassages: number;
  usable: boolean;
  /** Why a source cannot be selected. */
  reason?: "no_usable_text";
  /** Attached to the open document (preselected, up to the maximum). */
  attached: boolean;
}

/**
 * The sources of the active project the user may choose from (decision D1): live sources attached to or cited in the
 * project's documents, each with whether it has anything usable to send. Sources outside the project are never listed.
 */
export async function projectSourceOptions(snapshot: ResearchSnapshot, pdfLibrary: PdfLibraryState): Promise<SourceOption[]> {
  const bounded = applyProjectBoundary(snapshot);
  const pdfReady = pdfLibrary === "ready";
  const snap: ResearchSnapshot = pdfReady ? bounded.snapshot : { ...bounded.snapshot, files: [] };
  const collected = await collectCandidates(snap, "project");
  const usable = new Map<string, number>();
  for (const c of collected.candidates) {
    const id = c.ref.sourceId;
    if (id !== undefined && c.text.trim() && c.cls && SYNTHESIS_CLASSES.has(c.cls)) usable.set(id, (usable.get(id) ?? 0) + 1);
  }
  const attached = new Set(snapshot.activeDocId ? snap.attachments.filter((a) => a.documentId === snapshot.activeDocId).map((a) => a.sourceId as string) : []);
  return snap.sources
    .filter((s) => s.deletedAt === undefined)
    .map((s) => {
      const n = usable.get(s.id) ?? 0;
      const c = collected.candidates.find((x) => x.kind === "source" && x.ref.sourceId === s.id);
      return { id: s.id, label: c?.label ?? s.title, title: s.title, usablePassages: n, usable: n > 0, ...(n > 0 ? {} : { reason: "no_usable_text" as const }), attached: attached.has(s.id) };
    });
}
