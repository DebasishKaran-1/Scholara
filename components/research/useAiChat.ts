"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_BUDGET } from "@/lib/ai/budget";
import { fetchAiStatus, streamChat } from "@/lib/ai/client/chat-client";
import { askContext, type PendingAnswer, runTurn, type ThreadEntry, type TurnDeps } from "@/lib/ai/client/run-turn";
import { ConversationStoreError, createMemoryConversationStore } from "@/lib/ai/conversation";
import type { PdfLibraryState } from "@/lib/ai/research-context";
import type { ResearchSnapshot } from "@/lib/ai/retrieval/collect";
import type { AiStatus, ChatScope } from "@/lib/ai/types";

/**
 * State and actions of the AI Chat panel (M4-B).
 *
 * - One conversation per document (B-D1), in the in-memory ConversationStore (A6; lost on reload, persistence is M4-C).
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

const newId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `m-${Date.now()}-${Math.random().toString(36).slice(2)}`);

export function useAiChat(args: UseAiChatArgs) {
  const argsRef = useRef(args);
  useEffect(() => {
    argsRef.current = args;
  });

  const [store] = useState(() => createMemoryConversationStore());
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
        buildContext: (before, question) => askContext(a, scope, question, before, maxInput),
      });
    },
    [turnDeps, availability],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);

  /** Starts an empty conversation for the active document. The previous one stays in memory until reload. */
  const newConversation = useCallback(() => {
    const id = argsRef.current.documentId;
    if (id && !busyRef.current) {
      convOf.current.delete(id);
      setConvView((v) => {
        const next = { ...v };
        delete next[id];
        return next;
      });
    }
  }, []);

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
    stop,
    newConversation,
  };
}
