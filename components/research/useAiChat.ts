"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_BUDGET } from "@/lib/ai/budget";
import { fetchAiStatus, streamChat } from "@/lib/ai/client/chat-client";
import { type AnswerError, type AnswerState, endAnswer, initialAnswer, reduceAnswer, sending, toStoredMessage } from "@/lib/ai/client/chat-state";
import { localReplyText } from "@/lib/ai/client/local-reply";
import { type ContextReport, ConversationStoreError, createMemoryConversationStore, type StoredMessage } from "@/lib/ai/conversation";
import { historyFor, previousQuestion } from "@/lib/ai/history";
import { buildResearchContext, type PdfLibraryState } from "@/lib/ai/research-context";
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

export interface ThreadEntry {
  message: StoredMessage;
  /** Why the answer failed, shown with it. Kept in memory with the thread, not in the stored message. */
  error?: AnswerError;
  /** The answer is shown but could not be stored (A6 limits). */
  notSaved?: string;
}

export interface PendingAnswer {
  documentId: string;
  conversationId: string;
  answer: AnswerState;
  report?: ContextReport;
}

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

  /** Sends a question. Resolves to the question to put back in the input when it was not answered (errors before streaming). */
  const send = useCallback(
    async (rawQuestion: string, scope: ChatScope): Promise<string | null> => {
      const question = rawQuestion.trim();
      const a = argsRef.current;
      if (!question || busyRef.current || !a.documentId || !a.projectId) return rawQuestion;
      busyRef.current = true;
      const documentId = a.documentId;
      try {
        let convId = convOf.current.get(documentId);
        if (!convId) {
          convId = (await store.createConversation({ projectId: a.projectId, documentId, title: question })).id;
          convOf.current.set(documentId, convId);
          const id = convId;
          setConvView((v) => ({ ...v, [documentId]: id }));
        }
        const before = (await store.getConversation(convId))?.messages ?? [];
        await save(convId, { message: { id: newId(), role: "user", text: question, citations: [], status: "complete", scope, createdAt: Date.now() } });

        const ac = new AbortController();
        abortRef.current = ac;
        lastEventAt.current = Date.now();
        setStalled(false);
        let state = initialAnswer();
        setPending({ documentId, conversationId: convId, answer: state });

        const maxInput = availability.state === "available" ? availability.status.maxInputTokens : DEFAULT_BUDGET.maxInputTokens;
        let ctx: Awaited<ReturnType<typeof buildResearchContext>>;
        try {
          ctx = await buildResearchContext({
            question,
            scope,
            snapshot: a.getSnapshot(),
            pdfLibrary: a.pdfLibrary,
            selection: scope === "selection" ? a.getSelection() : undefined,
            history: historyFor(before),
            previousQuestion: previousQuestion(before),
            budget: { maxInputTokens: maxInput, maxCompletionTokens: DEFAULT_BUDGET.maxCompletionTokens },
          });
        } catch {
          // Reading the research failed (for example the PDF text store). Nothing was sent; give the question back.
          setPending(null);
          const message = "Scholara could not gather the research for this question, so nothing was sent to the AI. Try again.";
          await save(convId, { message: { id: newId(), role: "assistant", origin: "local", text: "", citations: [], status: "error", scope, createdAt: Date.now() }, error: { code: "server", message } });
          return question;
        }
        const report = ctx.report;

        if (ac.signal.aborted) {
          state = endAnswer(state, true);
        } else if (ctx.nothingToSend) {
          // B-D3: Scholara's own message. Not an AI answer; nothing is sent.
          setPending(null);
          await save(convId, {
            message: { id: newId(), role: "assistant", origin: "local", text: localReplyText(report), citations: [], status: "complete", scope, context: { passages: 0, omitted: report.omitted, report }, createdAt: Date.now() },
          });
          return null;
        } else {
          state = sending(state);
          setPending({ documentId, conversationId: convId, answer: state, report });
          for await (const e of streamChat(ctx.body, { signal: ac.signal })) {
            lastEventAt.current = Date.now();
            state = reduceAnswer(state, e, report.sent);
            const snap = state;
            setPending((p) => (p ? { ...p, answer: snap } : p));
          }
          state = endAnswer(state, ac.signal.aborted);
        }

        setPending(null);
        setStalled(false);
        const err = state.error;
        if (err && (err.code === "rate_limited" || err.code === "local_limit" || err.code === "busy") && err.retryAfter) setCooldownUntil(Date.now() + err.retryAfter * 1000);
        if (err?.code === "not_configured") setAvailability({ state: "off" });
        await save(convId, { message: toStoredMessage(state, { id: newId(), createdAt: Date.now(), report }), ...(err ? { error: err } : {}) });
        // Nothing was answered: give the question back.
        return state.status === "error" && !state.text ? question : null;
      } finally {
        abortRef.current = null;
        busyRef.current = false;
        setPending(null);
      }
    },
    [store, save, availability],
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
