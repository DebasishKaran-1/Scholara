import { generateId } from "../documents";
import type { ChatScope, FlagReason, PassageKind, PassageRef, UsageReport } from "./types";

/**
 * AI conversations (approved decision A6, Revision 3).
 *
 * M4-A/B keep conversations in memory only (`createMemoryConversationStore`); they last until the page reloads.
 * Persistence (a separate IndexedDB database "scholara-ai") is deferred to M4-C and needs its own approval. The existing
 * "scholara:v1" localStorage payload and "scholara-files" IndexedDB database are never touched by this module.
 *
 * Messages store references to research, never copies of it: a citation keeps its Scholara ids, the passage label and a
 * short quote snapshot (at most 500 characters) so it can still be shown if the record is later deleted.
 *
 * Storage limits are enforced here already, so the behaviour is tested before anything is persisted. Nothing is ever
 * deleted automatically to make room, neither conversations nor any other Scholara data: a write that does not fit
 * fails with a "limit" error and the caller keeps the answer on screen, marked as not saved.
 */

export const SCHEMA_VERSION = 1;
export const QUOTE_SNAPSHOT_CHARS = 500;
export const MAX_TITLE_CHARS = 120;

export interface StorageLimits {
  maxMessagesPerConversation: number;
  maxMessageBytes: number;
  maxProjectBytes: number;
  maxTotalBytes: number;
  /** At most this share of the browser's reported origin quota (navigator.storage.estimate), when known. */
  maxQuotaShare: number;
  /** Warn at this share of any limit. */
  warnAt: number;
}

export const DEFAULT_LIMITS: StorageLimits = {
  maxMessagesPerConversation: 500,
  maxMessageBytes: 64 * 1024,
  maxProjectBytes: 25 * 1024 * 1024,
  maxTotalBytes: 50 * 1024 * 1024,
  maxQuotaShare: 0.1,
  warnAt: 0.8,
};

export interface StoredCitation {
  marker: string;
  kind: PassageKind;
  ref: PassageRef;
  label: string;
  /** Offset in the message text just after the cited claim. */
  at: number;
  /** Snapshot of the cited passage text, at most QUOTE_SNAPSHOT_CHARS. Shown only if the live record is gone. */
  quote: string;
}

export type MessageStatus = "complete" | "stopped" | "incomplete" | "error";

/**
 * One passage that was sent with a question (M4-B, decision B-D7). Kept so the user can see exactly what informed an
 * answer: the per-request marker, the Scholara ids and page, the label, and a short snapshot of the text that was sent.
 * A reference plus a snapshot, never a copy of the record (A6).
 */
export interface StoredPassage {
  marker: string;
  kind: PassageKind;
  label: string;
  ref: PassageRef;
  /** The text that was sent, at most QUOTE_SNAPSHOT_CHARS. */
  quote: string;
}

/** Counts of research that was not searched or not sent, and why. */
export interface ContextSkipped {
  /** PDFs whose text has not been extracted (pending, running, no text, failed or missing). */
  pdfsWithoutText: number;
  pdfsOfDeletedSources: number;
  evidenceOfMissingSources: number;
  deletedSources: number;
  /** PDFs of this project not searched because the PDF library was loading or unavailable. */
  pdfsNotSearched: number;
  /** Library records that belong to no document of the active project: never searched (strict project boundary). */
  outsideProject: { sources: number; evidence: number; files: number };
  /** Passages dropped because the same text was already included. */
  duplicates: number;
}

/** What was sent with one question (B-D7). Stored on the answer. */
export interface ContextReport {
  scope: ChatScope;
  projectId?: string;
  documentId?: string;
  sent: StoredPassage[];
  /** Relevant passages left out to stay within the free-tier budget. */
  omitted: number;
  /** How many of the sent passages are anchors from the active document (sent whatever the question). */
  anchors: number;
  /** Earlier turns sent as conversation history (not research). */
  historyTurns: number;
  selectionShortened: boolean;
  emptyDocument: boolean;
  /** True when at least one source, evidence or PDF passage was sent. */
  researchMatched: boolean;
  pdfLibrary: "ready" | "loading" | "unavailable";
  estimatedInputTokens: number;
  skipped: ContextSkipped;
}

export interface StoredMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  citations: StoredCitation[];
  flags?: { reason: FlagReason; raw: string; at: number }[];
  status: MessageStatus;
  scope?: ChatScope;
  /** "local": a message written by Scholara itself, not by the AI (B-D3). Absent means AI or user. */
  origin?: "ai" | "local";
  /** What was sent. `report` (M4-B) lists every passage with its ids, page and a snapshot; older messages have counts only. */
  context?: { passages: number; omitted: number; report?: ContextReport };
  usage?: UsageReport;
  model?: string;
  createdAt: number;
}

export interface Conversation {
  id: string;
  schemaVersion: number;
  projectId: string;
  documentId?: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: StoredMessage[];
}

export type ConversationSummary = Omit<Conversation, "messages"> & { messageCount: number };

export interface NewConversation {
  projectId: string;
  documentId?: string;
  title?: string;
}

export interface StorageUsage {
  conversations: number;
  messages: number;
  approxBytes: number;
  /** The effective total limit: the fixed cap, or the quota share when lower. */
  limitBytes: number;
  /** True at or above `warnAt` of the total limit. */
  nearLimit: boolean;
}

export interface ConversationExport {
  format: "scholara-ai-conversations";
  schemaVersion: number;
  exportedAt: number;
  conversations: Conversation[];
}

export interface ImportReport {
  added: number;
  /** Already present (same id): left unchanged. Importing the same file twice changes nothing. */
  skipped: number;
  /** Malformed or over a limit: not imported. */
  rejected: number;
}

export class ConversationStoreError extends Error {
  constructor(
    message: string,
    readonly kind: "limit" | "quota" | "not_found" | "invalid" | "unavailable",
  ) {
    super(message);
    this.name = "ConversationStoreError";
  }
}

export interface ConversationStore {
  listConversations(q: { projectId: string }): Promise<ConversationSummary[]>;
  getConversation(id: string): Promise<Conversation | undefined>;
  createConversation(meta: NewConversation): Promise<Conversation>;
  /** Atomic: either the whole message is stored or nothing changes. Throws ConversationStoreError("limit") when it does not fit. */
  appendMessage(conversationId: string, message: StoredMessage): Promise<void>;
  renameConversation(id: string, title: string): Promise<void>;
  /** User-initiated only. Never called automatically. */
  deleteConversation(id: string): Promise<void>;
  usage(): Promise<StorageUsage>;
  exportAll(): Promise<ConversationExport>;
  importAll(data: unknown): Promise<ImportReport>;
}

/* ---------- helpers ---------- */

const encoder = new TextEncoder();
export const byteSize = (v: unknown): number => encoder.encode(JSON.stringify(v)).length;

export const quoteSnapshot = (text: string): string => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= QUOTE_SNAPSHOT_CHARS ? t : `${t.slice(0, QUOTE_SNAPSHOT_CHARS - 1)}…`;
};

const cleanTitle = (t: string | undefined): string => (t ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS) || "New conversation";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const KINDS = new Set(["pdf", "evidence", "source", "draft", "note", "selection"]);
const STATUSES = new Set(["complete", "stopped", "incomplete", "error"]);

function validRef(v: unknown): v is PassageRef {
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

function validMessage(v: unknown): v is StoredMessage {
  if (!isObj(v)) return false;
  if (!isStr(v.id) || (v.role !== "user" && v.role !== "assistant") || !isStr(v.text) || !STATUSES.has(v.status as string) || !isNum(v.createdAt)) return false;
  if (v.origin !== undefined && v.origin !== "ai" && v.origin !== "local") return false;
  if (!validContext(v.context)) return false;
  if (!Array.isArray(v.citations)) return false;
  return v.citations.every(
    (c) => isObj(c) && isStr(c.marker) && KINDS.has(c.kind as string) && validRef(c.ref) && isStr(c.label) && isNum(c.at) && isStr(c.quote) && c.quote.length <= QUOTE_SNAPSHOT_CHARS,
  );
}

export function validConversation(v: unknown): v is Conversation {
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
    v.messages.every(validMessage) &&
    new Set(v.messages.map((m) => (m as StoredMessage).id)).size === v.messages.length
  );
}

const clone = <T>(v: T): T => structuredClone(v);

/* ---------- in-memory store ---------- */

export interface MemoryStoreOptions {
  limits?: Partial<StorageLimits>;
  /** The origin quota in bytes, from navigator.storage.estimate(). Undefined when unknown: only the fixed caps apply. */
  quotaBytes?: () => number | undefined;
  now?: () => number;
}

export function createMemoryConversationStore(opts: MemoryStoreOptions = {}): ConversationStore {
  const limits: StorageLimits = { ...DEFAULT_LIMITS, ...opts.limits };
  const now = opts.now ?? Date.now;
  const convs = new Map<string, Conversation>();

  const totalLimit = () => {
    const q = opts.quotaBytes?.();
    return q !== undefined && q > 0 ? Math.min(limits.maxTotalBytes, Math.floor(q * limits.maxQuotaShare)) : limits.maxTotalBytes;
  };
  const totalBytes = () => [...convs.values()].reduce((s, c) => s + byteSize(c), 0);
  const projectBytes = (projectId: string) => [...convs.values()].filter((c) => c.projectId === projectId).reduce((s, c) => s + byteSize(c), 0);

  /** Would storing `next` in place of the current version fit every limit? Returns the reason it does not. */
  function checkFits(next: Conversation): string | null {
    if (next.messages.length > limits.maxMessagesPerConversation) return `A conversation holds at most ${limits.maxMessagesPerConversation} messages. Start a new conversation.`;
    for (const m of next.messages) if (byteSize(m) > limits.maxMessageBytes) return "This message is too large to save.";
    const prev = convs.get(next.id);
    const delta = byteSize(next) - (prev ? byteSize(prev) : 0);
    if (projectBytes(next.projectId) + delta > limits.maxProjectBytes) return "This project's saved conversations have reached their storage limit. Export or delete conversations to save new ones.";
    if (totalBytes() + delta > totalLimit()) return "Saved conversations have reached their storage limit. Export or delete conversations to save new ones.";
    return null;
  }

  const get = (id: string) => {
    const c = convs.get(id);
    if (!c) throw new ConversationStoreError("Conversation not found.", "not_found");
    return c;
  };

  return {
    async listConversations({ projectId }) {
      return [...convs.values()]
        .filter((c) => c.projectId === projectId)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(({ messages, ...rest }) => ({ ...clone(rest), messageCount: messages.length }));
    },
    async getConversation(id) {
      const c = convs.get(id);
      return c ? clone(c) : undefined;
    },
    async createConversation(meta) {
      const t = now();
      const c: Conversation = {
        id: generateId("conv", new Set(convs.keys())),
        schemaVersion: SCHEMA_VERSION,
        projectId: meta.projectId,
        ...(meta.documentId ? { documentId: meta.documentId } : {}),
        title: cleanTitle(meta.title),
        createdAt: t,
        updatedAt: t,
        messages: [],
      };
      const why = checkFits(c);
      if (why) throw new ConversationStoreError(why, "limit");
      convs.set(c.id, c);
      return clone(c);
    },
    async appendMessage(conversationId, message) {
      const c = get(conversationId);
      if (!validMessage(message)) throw new ConversationStoreError("The message is not valid.", "invalid");
      if (c.messages.some((m) => m.id === message.id)) throw new ConversationStoreError("The message is already saved.", "invalid");
      const next: Conversation = { ...c, messages: [...c.messages, clone(message)], updatedAt: Math.max(c.updatedAt, now()) };
      const why = checkFits(next);
      if (why) throw new ConversationStoreError(why, "limit");
      convs.set(c.id, next);
    },
    async renameConversation(id, title) {
      const c = get(id);
      convs.set(id, { ...c, title: cleanTitle(title), updatedAt: Math.max(c.updatedAt, now()) });
    },
    async deleteConversation(id) {
      get(id);
      convs.delete(id);
    },
    async usage() {
      const approxBytes = totalBytes();
      const limitBytes = totalLimit();
      return {
        conversations: convs.size,
        messages: [...convs.values()].reduce((s, c) => s + c.messages.length, 0),
        approxBytes,
        limitBytes,
        nearLimit: approxBytes >= limits.warnAt * limitBytes,
      };
    },
    async exportAll() {
      return { format: "scholara-ai-conversations", schemaVersion: SCHEMA_VERSION, exportedAt: now(), conversations: [...convs.values()].map(clone) };
    },
    async importAll(data) {
      const report: ImportReport = { added: 0, skipped: 0, rejected: 0 };
      if (!isObj(data) || data.format !== "scholara-ai-conversations" || data.schemaVersion !== SCHEMA_VERSION || !Array.isArray(data.conversations)) {
        throw new ConversationStoreError("This is not a Scholara conversations export.", "invalid");
      }
      for (const c of data.conversations) {
        if (!validConversation(c)) {
          report.rejected++;
          continue;
        }
        if (convs.has(c.id)) {
          report.skipped++;
          continue;
        }
        if (checkFits(c)) {
          report.rejected++;
          continue;
        }
        convs.set(c.id, clone(c));
        report.added++;
      }
      return report;
    },
  };
}
