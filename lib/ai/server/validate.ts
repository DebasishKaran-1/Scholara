import "server-only";
import { type Budget, MAX_HISTORY_TURN_CHARS, MAX_HISTORY_TURNS, MAX_PASSAGES, MAX_QUESTION_CHARS, maxPromptChars } from "../budget";
import { coherentClass } from "../grounding/class";
import { type AiErrorCode, type ChatRequestBody, type ChatScope, type ContextPassage, EVIDENCE_KINDS, type HistoryTurn, type PassageKind, type PassageRef, type RetrievalNote } from "../types";

/**
 * Validates the chat request body by hand, in the style of parseSource/parseEvidence: unknown fields are dropped, wrong
 * types are rejected, and sizes are capped. The server never trusts the browser's budget estimate (A10).
 */

export type Parsed = { ok: true; body: ChatRequestBody } | { ok: false; status: number; code: AiErrorCode; message: string };

const KINDS: ReadonlySet<PassageKind> = new Set(["pdf", "evidence", "source", "draft", "note", "selection"]);
const SCOPES: ReadonlySet<ChatScope> = new Set(["document", "selection", "project"]);
const MAX_LABEL = 300;
const MAX_ID = 200;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const bad = (message: string): Parsed => ({ ok: false, status: 400, code: "bad_request", message });

function ref(v: unknown): PassageRef | null {
  if (!isObj(v)) return null;
  const out: PassageRef = {};
  for (const k of ["sourceId", "evidenceId", "fileId", "documentId"] as const) {
    const x = v[k];
    if (x === undefined) continue;
    if (typeof x !== "string" || !x || x.length > MAX_ID) return null;
    out[k] = x;
  }
  if (v.page !== undefined) {
    if (!Number.isInteger(v.page) || (v.page as number) < 1 || (v.page as number) > 100000) return null;
    out.page = v.page as number;
  }
  return out;
}

const count = (v: unknown): number | undefined => (Number.isInteger(v) && (v as number) > 0 && (v as number) <= 100000 ? (v as number) : undefined);

/** The retrieval note is counts and one flag only; anything else is dropped, so it can never carry research text. */
function parseRetrieval(v: unknown): RetrievalNote | undefined {
  if (!isObj(v)) return undefined;
  const out: RetrievalNote = {};
  if (v.noResearchMatched === true) out.noResearchMatched = true;
  const omitted = count(v.omitted);
  if (omitted) out.omitted = omitted;
  const pdfs = count(v.pdfsWithoutText);
  if (pdfs) out.pdfsWithoutText = pdfs;
  const sel = count(v.sourcesSelected);
  if (sel) out.sourcesSelected = sel;
  const noText = count(v.sourcesWithoutText);
  if (noText) out.sourcesWithoutText = noText;
  const budget = count(v.sourcesOmittedForBudget);
  if (budget) out.sourcesOmittedForBudget = budget;
  return Object.keys(out).length ? out : undefined;
}

export function parseChatBody(raw: unknown, budget: Budget): Parsed {
  if (!isObj(raw)) return bad("The request body must be a JSON object.");
  const question = typeof raw.question === "string" ? raw.question.trim() : "";
  if (!question) return bad("Ask a question.");
  if (question.length > MAX_QUESTION_CHARS) return { ok: false, status: 413, code: "too_large", message: "The question is too long." };
  const scope = raw.scope as ChatScope;
  if (!SCOPES.has(scope)) return bad("Unknown scope.");

  if (!Array.isArray(raw.passages)) return bad("Passages are missing.");
  if (raw.passages.length > MAX_PASSAGES) return { ok: false, status: 413, code: "too_large", message: "Too many passages." };
  const passages: ContextPassage[] = [];
  for (const p of raw.passages) {
    if (!isObj(p) || !KINDS.has(p.kind as PassageKind) || typeof p.text !== "string" || typeof p.label !== "string") return bad("A passage is malformed.");
    const r = ref(p.ref);
    if (!r) return bad("A passage reference is malformed.");
    const text = p.text.trim();
    if (!text) continue;
    // The class is advisory (plan 4.4): accepted only when coherent with the kind, otherwise the weakest class for that kind.
    passages.push({ kind: p.kind as PassageKind, cls: coherentClass(p.kind as PassageKind, p.cls), label: p.label.replace(/\s+/g, " ").trim().slice(0, MAX_LABEL), text, ref: r });
  }

  const history: HistoryTurn[] = [];
  if (raw.history !== undefined) {
    if (!Array.isArray(raw.history)) return bad("History is malformed.");
    for (const h of raw.history.slice(-MAX_HISTORY_TURNS)) {
      if (!isObj(h) || (h.role !== "user" && h.role !== "assistant") || typeof h.text !== "string") return bad("History is malformed.");
      history.push({ role: h.role, text: h.text.slice(0, MAX_HISTORY_TURN_CHARS + 1) });
    }
  }

  const retrieval = parseRetrieval(raw.retrieval);
  const omitted = Number.isInteger(raw.omitted) && (raw.omitted as number) >= 0 ? (raw.omitted as number) : 0;
  const task = raw.task === "synthesis" ? "synthesis" : "chat";

  // A synthesis (plan 10.1): 2 to 8 distinct sources among its research passages, and no history. Advisory like every
  // browser-asserted field: the server cannot see the library.
  if (task === "synthesis") {
    const sources = new Set(passages.filter((p) => EVIDENCE_KINDS.has(p.kind) && p.ref.sourceId !== undefined).map((p) => p.ref.sourceId));
    if (sources.size < 2 || sources.size > 8) return bad("A synthesis needs passages from 2 to 8 sources.");
    history.length = 0;
  }

  // Hard size cap, independent of any token estimate.
  const chars = question.length + passages.reduce((s, p) => s + p.text.length + p.label.length, 0) + history.reduce((s, h) => s + h.text.length, 0);
  if (chars > maxPromptChars(budget)) return { ok: false, status: 413, code: "too_large", message: "Too much context for one request. Ask a narrower question." };

  return { ok: true, body: { question, scope, history, passages, omitted, ...(retrieval ? { retrieval } : {}), task } };
}
