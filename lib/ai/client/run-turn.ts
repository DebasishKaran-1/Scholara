import { DEFAULT_BUDGET } from "../budget";
import type { ContextReport, ConversationStore, StoredMessage } from "../conversation";
import { historyFor, previousQuestion } from "../history";
import type { SemanticRanker } from "../rag/semantic";
import { type BuiltContext, buildResearchContext, type PdfLibraryState } from "../research-context";
import type { ResearchSnapshot } from "../retrieval/collect";
import type { AiEvent, ChatRequestBody, ChatScope } from "../types";
import { type AnswerError, type AnswerState, endAnswer, initialAnswer, reduceAnswer, sending, toStoredMessage } from "./chat-state";
import { localReplyText } from "./local-reply";

/**
 * One question → one answer, without React (M4-D S0, decision D16).
 *
 * This is the body of `useAiChat.send` (M4-B/M4-C), moved here unchanged so a second kind of turn can reuse it later. It owns
 * the ORDER of the steps and nothing else: every effect (store, network, React state, timers, refs) is injected through
 * `TurnDeps`, so the flow is tested with fakes and the hook stays a thin wrapper.
 *
 * The order, which the regression tests pin down (they were written against the pre-extraction behaviour):
 *  1. Empty question, no document/project, or already busy: return the raw question, start nothing.
 *  2. Mark busy. Get or create this document's conversation (titled with the question).
 *  3. Snapshot the messages before this turn (they are the history source), then SAVE THE USER MESSAGE FIRST.
 *  4. Start a request (abort controller), reset the stall timer, show the pending answer.
 *  5. Build the context. If that throws: save a local error message, clear pending, return the question. Nothing was sent.
 *  6. Aborted while building: end the answer as stopped and go on to the save.
 *  7. Nothing to send (B-D3): save Scholara's own message, return null. No stream call.
 *  8. Otherwise stream: reduce every event with the passages that were sent, then end the answer.
 *  9. Clear pending. A rate limit starts the cooldown; "not configured" marks AI off. Save the answer.
 * 10. Return the question to put back in the input only when the answer failed with no text; otherwise null.
 * 11. Always (finally): release the request, the busy flag and the pending answer.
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

/** Everything `runTurn` does to the outside world. The hook supplies the real ones, tests supply fakes. */
export interface TurnDeps {
  store: Pick<ConversationStore, "createConversation" | "getConversation">;
  /** Stores a message and appends the entry to the thread (marked "not saved" when it does not fit). Never throws. */
  save(conversationId: string, entry: ThreadEntry): Promise<void>;
  streamChat(body: ChatRequestBody, opts: { signal: AbortSignal }): AsyncIterable<AiEvent>;
  newId(): string;
  now(): number;
  /** The conversation shown for this document, if one exists. */
  conversationFor(documentId: string): string | undefined;
  /** Remembers (and shows) the conversation created for this document. */
  rememberConversation(documentId: string, conversationId: string): void;
  /** One request at a time. `tryStart` returns false when busy; `end` also releases the abort controller. */
  busy: { tryStart(): boolean; end(): void };
  /** Creates the AbortController for this request and keeps it so Stop can abort it. */
  beginRequest(): AbortController;
  ui: {
    setPending(p: PendingAnswer | null): void;
    /** Replaces only the answer of the pending entry (no-op when nothing is pending). */
    setPendingAnswer(answer: AnswerState): void;
    /** Records that the stream is alive (resets the "still working" timer). */
    markActivity(): void;
    setStalled(stalled: boolean): void;
    /** Epoch milliseconds when the next request may be sent. */
    setCooldownUntil(at: number): void;
    setAvailabilityOff(): void;
  };
}

export interface Turn {
  /** The question as typed. Returned unchanged when nothing was started. */
  rawQuestion: string;
  scope: ChatScope;
  /** Null when there is no active project or document. */
  ids: { projectId: string; documentId: string } | null;
  /** Builds what will be sent, from the messages before this turn. Throwing means "the research could not be gathered". */
  buildContext(before: readonly StoredMessage[], question: string): Promise<BuiltContext>;
  /** Extra optional fields for the stored user message. Absent: the message has exactly the fields it has always had. */
  userExtras?: Partial<StoredMessage>;
  /** Defaults to the B-D3 text. */
  localReplyText?: (report: ContextReport) => string;
  /** Defaults to `toStoredMessage`. */
  finalize?: typeof toStoredMessage;
}

/** What an Ask turn reads from the workspace, at the moment of sending. */
export interface AskSources {
  getSnapshot(): ResearchSnapshot;
  /** The full selected text in the editor, or "". */
  getSelection(): string;
  pdfLibrary: PdfLibraryState;
}

/** The Ask-mode context: exactly the call `useAiChat.send` made before the extraction (pinned by tests/ai-ask-golden.test.ts). */
export function askContext(src: AskSources, scope: ChatScope, question: string, before: readonly StoredMessage[], maxInputTokens: number, semantic?: SemanticRanker): Promise<BuiltContext> {
  return buildResearchContext({
    question,
    scope,
    snapshot: src.getSnapshot(),
    pdfLibrary: src.pdfLibrary,
    selection: scope === "selection" ? src.getSelection() : undefined,
    history: historyFor(before),
    previousQuestion: previousQuestion(before),
    budget: { maxInputTokens, maxCompletionTokens: DEFAULT_BUDGET.maxCompletionTokens },
    ...(semantic ? { semantic } : {}),
  });
}

const RATE_CODES = new Set(["rate_limited", "local_limit", "busy"]);

/** Resolves to the question to put back in the input when it was not answered, otherwise null. */
export async function runTurn(deps: TurnDeps, turn: Turn): Promise<string | null> {
  const question = turn.rawQuestion.trim();
  const { scope, ids } = turn;
  if (!question || !ids) return turn.rawQuestion;
  if (!deps.busy.tryStart()) return turn.rawQuestion;
  const { projectId, documentId } = ids;
  try {
    let convId = deps.conversationFor(documentId);
    if (!convId) {
      convId = (await deps.store.createConversation({ projectId, documentId, title: question })).id;
      deps.rememberConversation(documentId, convId);
    }
    const before = (await deps.store.getConversation(convId))?.messages ?? [];
    await deps.save(convId, { message: { id: deps.newId(), role: "user", text: question, citations: [], status: "complete", scope, createdAt: deps.now(), ...turn.userExtras } });

    const ac = deps.beginRequest();
    deps.ui.markActivity();
    deps.ui.setStalled(false);
    let state = initialAnswer();
    deps.ui.setPending({ documentId, conversationId: convId, answer: state });

    let ctx: BuiltContext;
    try {
      ctx = await turn.buildContext(before, question);
    } catch {
      // Reading the research failed (for example the PDF text store). Nothing was sent; give the question back.
      deps.ui.setPending(null);
      const message = "Scholara could not gather the research for this question, so nothing was sent to the AI. Try again.";
      await deps.save(convId, { message: { id: deps.newId(), role: "assistant", origin: "local", text: "", citations: [], status: "error", scope, createdAt: deps.now() }, error: { code: "server", message } });
      return question;
    }
    const report = ctx.report;

    if (ac.signal.aborted) {
      state = endAnswer(state, true);
    } else if (ctx.nothingToSend) {
      // B-D3: Scholara's own message. Not an AI answer; nothing is sent.
      deps.ui.setPending(null);
      await deps.save(convId, {
        message: { id: deps.newId(), role: "assistant", origin: "local", text: (turn.localReplyText ?? localReplyText)(report), citations: [], status: "complete", scope, context: { passages: 0, omitted: report.omitted, report }, createdAt: deps.now() },
      });
      return null;
    } else {
      state = sending(state);
      deps.ui.setPending({ documentId, conversationId: convId, answer: state, report });
      for await (const e of deps.streamChat(ctx.body, { signal: ac.signal })) {
        deps.ui.markActivity();
        state = reduceAnswer(state, e, report.sent);
        deps.ui.setPendingAnswer(state);
      }
      state = endAnswer(state, ac.signal.aborted);
    }

    deps.ui.setPending(null);
    deps.ui.setStalled(false);
    const err = state.error;
    if (err && RATE_CODES.has(err.code) && err.retryAfter) deps.ui.setCooldownUntil(deps.now() + err.retryAfter * 1000);
    if (err?.code === "not_configured") deps.ui.setAvailabilityOff();
    await deps.save(convId, { message: (turn.finalize ?? toStoredMessage)(state, { id: deps.newId(), createdAt: deps.now(), report }), ...(err ? { error: err } : {}) });
    // Nothing was answered: give the question back.
    return state.status === "error" && !state.text ? question : null;
  } finally {
    deps.busy.end();
    deps.ui.setPending(null);
  }
}
