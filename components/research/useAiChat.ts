"use client";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { DEFAULT_BUDGET } from "@/lib/ai/budget";
import { fetchAiStatus, streamChat } from "@/lib/ai/client/chat-client";
import { toStoredMessage } from "@/lib/ai/client/chat-state";
import { getSemanticRanker } from "@/components/research/semantic";
import { askContext, type PendingAnswer, runTurn, type ThreadEntry, type TurnDeps } from "@/lib/ai/client/run-turn";
import { ConversationStoreError, createMemoryConversationStore, type ConversationSummary } from "@/lib/ai/conversation";
import { createPersistentStore, type PersistState } from "@/lib/ai/client/persistent-store";
import { getPersistAccount, getPersistServerSnapshot, subscribePersist } from "@/lib/ai/client/persist-flag";
import { remoteConversations } from "@/lib/ai/client/remote-conversations";
import type { PdfLibraryState } from "@/lib/ai/research-context";
import { SYNTHESIS_PROMPT_VERSION } from "@/lib/ai/prompt";
import { synthesisContext, selectionKey, synthesisLocalReplyText } from "@/lib/ai/synthesis/context";
import { projectSourceOptions, selectForSynthesis, type SourceOption, type SynthesisSelection } from "@/lib/ai/synthesis/select";
import type { ResearchSnapshot } from "@/lib/ai/retrieval/collect";
import type { AiStatus, ChatScope } from "@/lib/ai/types";

/**
 * State and actions of the AI Chat panel (M4-B).
 *
 * - One conversation per document (B-D1), in the in-memory ConversationStore (A6). Lost on reload unless the user has switched on
 *   "save AI conversations to my account" (M6-F): then every write is also queued to the account and the latest conversation of a
 *   document is restored when it is opened.
 * - Context is built from scratch for every question, at the moment it is sent, from the getters (no cache, §6).
 * - One request at a time (free tier). No automatic retries. A rate limit starts a countdown.
 * - A question with nothing to send is answered locally by Scholara, without calling the AI (B-D3).
 * - Deleting the document a question was asked in stops that request.
 */

export type { PendingAnswer, ThreadEntry };

export type AiAvailability = { state: "checking" } | { state: "available"; status: AiStatus } | { state: "off" } | { state: "denied"; message: string } | { state: "unknown" };

export interface UseAiChatArgs {
  projectId: string | null;
  documentId: string | null;
  /** Every document id that still exists. */
  documentIds: readonly string[];
  getSnapshot: () => ResearchSnapshot;
  /** The full selected text in the editor, or "". */
  getSelection: () => string;
  pdfLibrary: PdfLibraryState;
}

export const STALL_MS = 60_000;

/** What `sendSynthesis` did. "changed": the research differs from the preview, so the preview was rebuilt and NOTHING was sent. */
export type SynthesisSendResult = { status: "sent" } | { status: "changed"; preview: SynthesisSelection } | { status: "invalid" };

const newId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `m-${Date.now()}-${Math.random().toString(36).slice(2)}`);

export function useAiChat(args: UseAiChatArgs) {
  const argsRef = useRef(args);
  useEffect(() => {
    argsRef.current = args;
  });

  const persistAccount = useSyncExternalStore(subscribePersist, getPersistAccount, getPersistServerSnapshot);
  const persistOn = persistAccount !== null;
  const [pstate, setPstate] = useState<PersistState>({ pending: 0, rejected: 0, paused: null, lastError: "" });
  const [store] = useState(() =>
    createPersistentStore({ memory: createMemoryConversationStore(), remote: remoteConversations, enabled: () => getPersistAccount() !== null, onState: setPstate }),
  );
  /** Documents where the user started a new conversation this session: not auto-restored again. */
  const freshDocs = useRef(new Set<string>());
  const [history, setHistory] = useState<ConversationSummary[]>([]);
  /** documentId → the conversation shown for it. */
  const convOf = useRef(new Map<string, string>());
  /** The same map, as state, for rendering. */
  const [convView, setConvView] = useState<Record<string, string>>({});
  const [threads, setThreads] = useState<Record<string, ThreadEntry[]>>({});
  const [pending, setPending] = useState<PendingAnswer | null>(null);
  const [availability, setAvailability] = useState<AiAvailability>({ state: "checking" });
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [stalled, setStalled] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const lastEventAt = useRef(0);
  const busyRef = useRef(false);

  // Ask the server once whether AI is available (B-D4). If it cannot be asked, the first question finds out.
  useEffect(() => {
    const ac = new AbortController();
    fetchAiStatus({ signal: ac.signal }).then((r) => {
      if (ac.signal.aborted) return;
      if (!r) setAvailability({ state: "unknown" });
      else if ("denied" in r) setAvailability({ state: "denied", message: r.denied });
      else setAvailability(r.status.available ? { state: "available", status: r.status } : { state: "off" });
    });
    return () => ac.abort();
  }, []);

  // Countdown after a rate limit, and the "still working" notice. A one-second tick only while one of them is active.
  useEffect(() => {
    if (cooldownUntil === null && !pending) return;
    const t = setInterval(() => {
      const n = Date.now();
      setNow(n);
      if (cooldownUntil !== null && n >= cooldownUntil) setCooldownUntil(null);
      setStalled(!!pending && pending.answer.phase !== "finished" && n - lastEventAt.current > STALL_MS);
    }, 1000);
    return () => clearInterval(t);
  }, [cooldownUntil, pending]);

  // The document a question was asked in was deleted: stop the request.
  const docKey = args.documentIds.join("\n");
  useEffect(() => {
    if (pending && !docKey.split("\n").includes(pending.documentId)) abortRef.current?.abort();
  }, [docKey, pending]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const appendEntry = useCallback((convId: string, entry: ThreadEntry) => setThreads((t) => ({ ...t, [convId]: [...(t[convId] ?? []), entry] })), []);

  /** Shows a conversation (already in memory) for a document. */
  const showConversation = useCallback((documentId: string, conv: { id: string; messages: import("@/lib/ai/conversation").StoredMessage[] }) => {
    convOf.current.set(documentId, conv.id);
    setConvView((v) => ({ ...v, [documentId]: conv.id }));
    setThreads((t) => ({ ...t, [conv.id]: conv.messages.map((message) => ({ message })) }));
  }, []);

  // Switching saving on uploads what is already on screen; switching it off forgets queued writes.
  const wasOn = useRef(false);
  useEffect(() => {
    if (persistOn && !wasOn.current) void store.uploadExisting();
    if (!persistOn && wasOn.current) { store.clearQueue(); setHistory([]); }
    wasOn.current = persistOn;
  }, [persistOn, store]);
  useEffect(() => {
    const online = () => void store.flush();
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, [store]);

  // Opening a document restores its most recent saved conversation (unless one is already showing or the user started a new one).
  const restoreProject = args.projectId, restoreDoc = args.documentId;
  useEffect(() => {
    if (!persistOn || !restoreProject || !restoreDoc) return;
    if (convOf.current.has(restoreDoc) || freshDocs.current.has(restoreDoc)) return;
    let cancelled = false;
    void store.restoreLatest(restoreProject, restoreDoc).then((conv) => {
      if (cancelled || !conv || convOf.current.has(restoreDoc) || freshDocs.current.has(restoreDoc)) return;
      showConversation(restoreDoc, conv);
    });
    return () => { cancelled = true; };
  }, [persistOn, restoreProject, restoreDoc, store, showConversation]);

  /** Stores a message; the entry stays on screen marked "not saved" if it does not fit. */
  const save = useCallback(
    async (convId: string, entry: ThreadEntry) => {
      try {
        await store.appendMessage(convId, entry.message);
        appendEntry(convId, entry);
      } catch (e) {
        appendEntry(convId, { ...entry, notSaved: e instanceof ConversationStoreError ? e.message : "This message could not be saved." });
      }
    },
    [store, appendEntry],
  );

  /** The effects of one turn, handed to `runTurn` (M4-D S0, D16): the flow itself lives in lib/ai/client/run-turn.ts. */
  const turnDeps = useMemo<TurnDeps>(
    () => ({
      store,
      save,
      streamChat,
      newId,
      now: () => Date.now(),
      conversationFor: (documentId) => convOf.current.get(documentId),
      rememberConversation: (documentId, conversationId) => {
        convOf.current.set(documentId, conversationId);
        setConvView((v) => ({ ...v, [documentId]: conversationId }));
      },
      busy: {
        tryStart: () => {
          if (busyRef.current) return false;
          busyRef.current = true;
          return true;
        },
        end: () => {
          abortRef.current = null;
          busyRef.current = false;
        },
      },
      beginRequest: () => {
        const ac = new AbortController();
        abortRef.current = ac;
        return ac;
      },
      ui: {
        setPending,
        setPendingAnswer: (answer) => setPending((p) => (p ? { ...p, answer } : p)),
        markActivity: () => {
          lastEventAt.current = Date.now();
        },
        setStalled,
        setCooldownUntil,
        setAvailabilityOff: () => setAvailability({ state: "off" }),
      },
    }),
    [store, save],
  );

  /** Sends a question. Resolves to the question to put back in the input when it was not answered (errors before streaming). */
  const send = useCallback(
    async (rawQuestion: string, scope: ChatScope): Promise<string | null> => {
      const a = argsRef.current;
      const maxInput = availability.state === "available" ? availability.status.maxInputTokens : DEFAULT_BUDGET.maxInputTokens;
      return runTurn(turnDeps, {
        rawQuestion,
        scope,
        ids: a.documentId && a.projectId ? { projectId: a.projectId, documentId: a.documentId } : null,
        buildContext: (before, question) => askContext(a, scope, question, before, maxInput, getSemanticRanker()),
      });
    },
    [turnDeps, availability],
  );

  const maxInput = () => (availability.state === "available" ? availability.status.maxInputTokens : DEFAULT_BUDGET.maxInputTokens);
  const budget = () => ({ maxInputTokens: maxInput(), maxCompletionTokens: DEFAULT_BUDGET.maxCompletionTokens });

  /** The sources of the active project the user may pick from (free, local). */
  const synthesisSources = useCallback((): Promise<SourceOption[]> => {
    const a = argsRef.current;
    return projectSourceOptions(a.getSnapshot(), a.pdfLibrary);
  }, []);

  /** Preflight (D7): builds the request from the research as it is now. Free, local; nothing is sent and nothing is stored. */
  const prepareSynthesis = useCallback(
    (sourceIds: readonly string[], focus: string): Promise<SynthesisSelection | { ok: false; reason: string }> => {
      const a = argsRef.current;
      return selectForSynthesis({ snapshot: a.getSnapshot(), pdfLibrary: a.pdfLibrary, sourceIds, focus, budget: budget() });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [availability],
  );

  /**
   * Sends a synthesis. The context is rebuilt first and compared with the preview the user saw (D7): if the research changed,
   * the preview is returned refreshed and no request is made and nothing is stored.
   */
  const sendSynthesis = useCallback(
    async (sourceIds: readonly string[], focus: string, previewKey: string): Promise<SynthesisSendResult> => {
      const a = argsRef.current;
      if (!a.documentId || !a.projectId) return { status: "invalid" };
      const fresh = await selectForSynthesis({ snapshot: a.getSnapshot(), pdfLibrary: a.pdfLibrary, sourceIds, focus, budget: budget() });
      if (!fresh.ok || fresh.sources.length < 2) return { status: "invalid" };
      if (selectionKey(fresh) !== previewKey) return { status: "changed", preview: fresh };
      const stored = { v: 1 as const, sourceIds: fresh.sources.map((x) => x.sourceId as string), ...(focus.trim() ? { focus: focus.replace(/\s+/g, " ").trim().slice(0, 300) } : {}), promptVersion: SYNTHESIS_PROMPT_VERSION };
      await runTurn(turnDeps, {
        rawQuestion: fresh.body.question,
        scope: "project",
        ids: { projectId: a.projectId, documentId: a.documentId },
        buildContext: async () => synthesisContext(fresh, a.pdfLibrary),
        userExtras: { synthesis: stored },
        localReplyText: synthesisLocalReplyText,
        finalize: (state, meta) => toStoredMessage(state, { ...meta, synthesis: stored }),
      });
      return { status: "sent" };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [turnDeps, availability],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);

  /** Starts an empty conversation for the active document. The previous one stays in memory until reload. */
  const newConversation = useCallback(() => {
    const id = argsRef.current.documentId;
    if (id && !busyRef.current) {
      freshDocs.current.add(id);
      convOf.current.delete(id);
      setConvView((v) => {
        const next = { ...v };
        delete next[id];
        return next;
      });
    }
  }, []);

  /** Earlier saved conversations of the active document (account saving on). Loaded when the list is opened. */
  const loadHistory = useCallback(async () => {
    const a = argsRef.current;
    if (!a.projectId || !a.documentId) return;
    setHistory(await store.history(a.projectId, a.documentId));
  }, [store]);
  const openConversation = useCallback(async (id: string) => {
    const a = argsRef.current;
    if (!a.documentId || busyRef.current) return;
    const conv = await store.open(id);
    if (conv) { freshDocs.current.delete(a.documentId); showConversation(a.documentId, conv); }
  }, [store, showConversation]);

  const convId = args.documentId ? convView[args.documentId] : undefined;
  const thread = convId ? (threads[convId] ?? []) : [];
  const cooldown = cooldownUntil !== null ? Math.max(0, Math.ceil((cooldownUntil - now) / 1000)) : 0;

  return {
    availability,
    thread,
    /** The answer being written, when it belongs to the active document. */
    pending: pending && pending.documentId === args.documentId ? pending : null,
    /** A question is being answered (possibly in another document). */
    busy: pending !== null,
    busyElsewhere: pending !== null && pending.documentId !== args.documentId,
    stalled,
    cooldown,
    send,
    synthesisSources,
    prepareSynthesis,
    sendSynthesis,
    stop,
    newConversation,
    /** Saving to the account: whether it is on, what is waiting to be saved, and the earlier conversations of this document. */
    persistence: { enabled: persistOn, state: pstate, history, loadHistory, openConversation, retry: () => void store.flush() },
    activeConversationId: convId,
  };
}
