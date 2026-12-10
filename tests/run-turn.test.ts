import { describe, expect, it } from "vitest";
import { endAnswer, initialAnswer, reduceAnswer, sending, toStoredMessage } from "../lib/ai/client/chat-state";
import { localReplyText } from "../lib/ai/client/local-reply";
import { type PendingAnswer, runTurn, type ThreadEntry, type Turn, type TurnDeps } from "../lib/ai/client/run-turn";
import { type ContextReport, createMemoryConversationStore, type StoredMessage } from "../lib/ai/conversation";
import { historyFor } from "../lib/ai/history";
import type { BuiltContext } from "../lib/ai/research-context";
import type { AiEvent, ChatScope } from "../lib/ai/types";

/**
 * M4-D S0 (decision D16): the 12 behaviours of the ask flow, pinned on the pure `runTurn`. They describe what
 * `useAiChat.send` did before the extraction (plan 16.6); every one is also exercised end to end by the browser suites e2e17/18/19.
 * Fakes only: no React, no network, no key.
 */

const NOW = 1_800_000_000_000;
const report = (over: Partial<ContextReport> = {}): ContextReport => ({
  scope: "document",
  sent: [{ marker: "P1", kind: "pdf", label: "Vaswani (2017), PDF page 2", ref: { sourceId: "S1", fileId: "pdf-a", page: 2 }, quote: "Attention scales quadratically.", cls: "pdf_text", fp: "fp1", fieldFp: "ffp1", sourceTitle: "Attention is all you need", fileHash: "h1" }],
  omitted: 2,
  anchors: 0,
  historyTurns: 0,
  selectionShortened: false,
  emptyDocument: false,
  researchMatched: true,
  pdfLibrary: "ready",
  estimatedInputTokens: 800,
  skipped: { pdfsWithoutText: 0, pdfsOfDeletedSources: 0, evidenceOfMissingSources: 0, deletedSources: 0, pdfsNotSearched: 0, outsideProject: { sources: 0, evidence: 0, files: 0 }, duplicates: 0 },
  promptVersion: 2,
  ...over,
});
const built = (over: Partial<BuiltContext> = {}, rep: ContextReport = report()): BuiltContext => ({
  body: { question: "What about attention?", scope: "document", history: [], passages: [{ marker: "P1", kind: "pdf", label: "x", text: "y", ref: { sourceId: "S1" } } as never] },
  report: rep,
  nothingToSend: false,
  ...over,
});

const START: AiEvent = { type: "start", requestId: "r1", model: "openai/gpt-oss-120b", passages: 1, omitted: 2, promptVersion: 2 };
const DONE: AiEvent = { type: "done", finish: "stop", usage: { inputTokens: 100, outputTokens: 20, estimated: false } };
const CITE: AiEvent = { type: "citation", seq: 1, marker: "P1", from: 0, at: 32, kind: "pdf", ref: { sourceId: "S1", fileId: "pdf-a", page: 2 }, label: "Vaswani (2017), PDF page 2" };
const STMT: AiEvent = { type: "statement", seq: 2, from: 0, to: 32, cls: "cited", markers: ["P1"], sentences: 1 };
const GOOD: AiEvent[] = [START, { type: "text", text: "Attention scales " }, { type: "text", text: "quadratically." }, CITE, STMT, DONE];
const errorEvent = (code: string, extra: object = {}): AiEvent => ({ type: "error", code, message: "no", ...extra }) as AiEvent;

interface Rig {
  deps: TurnDeps;
  log: string[];
  saved: ThreadEntry[];
  pendings: (PendingAnswer | null)[];
  answers: string[];
  cooldowns: number[];
  controllers: AbortController[];
  built: { before: readonly StoredMessage[]; question: string }[];
  conv: Map<string, string>;
  store: ReturnType<typeof createMemoryConversationStore>;
  state: { busy: boolean; off: number; stalled: boolean[]; activity: number; streamBodies: unknown[] };
}

function rig(opts: { events?: AiEvent[] | (() => AsyncIterable<AiEvent>); busy?: boolean; failSave?: boolean } = {}): Rig {
  const store = createMemoryConversationStore({ now: () => NOW });
  const log: string[] = [];
  const saved: ThreadEntry[] = [];
  const conv = new Map<string, string>();
  const r = { log, saved, pendings: [], answers: [], cooldowns: [], controllers: [], built: [], conv, store, state: { busy: opts.busy ?? false, off: 0, stalled: [] as boolean[], activity: 0, streamBodies: [] as unknown[] } } as unknown as Rig;
  let n = 0;
  r.deps = {
    store: {
      async createConversation(m) {
        log.push("createConversation");
        return store.createConversation(m);
      },
      async getConversation(id) {
        log.push("getConversation");
        return store.getConversation(id);
      },
    },
    async save(convId, entry) {
      log.push(`save:${entry.message.role}:${entry.message.origin ?? "-"}:${entry.message.status}`);
      if (opts.failSave) throw new Error("save exploded");
      await store.appendMessage(convId, entry.message);
      saved.push(entry);
    },
    streamChat(body, { signal }) {
      log.push("stream");
      r.state.streamBodies.push(body);
      const ev = opts.events ?? GOOD;
      if (typeof ev === "function") return ev();
      return (async function* () {
        for (const e of ev) {
          if (signal.aborted) return;
          yield e;
        }
      })();
    },
    newId: () => `id-${++n}`,
    now: () => NOW,
    conversationFor: (d) => conv.get(d),
    rememberConversation(d, c) {
      log.push("remember");
      conv.set(d, c);
    },
    busy: {
      tryStart() {
        log.push("tryStart");
        if (r.state.busy) return false;
        r.state.busy = true;
        return true;
      },
      end() {
        log.push("busy.end");
        r.state.busy = false;
      },
    },
    beginRequest() {
      log.push("beginRequest");
      const ac = new AbortController();
      r.controllers.push(ac);
      return ac;
    },
    ui: {
      setPending: (p) => void r.pendings.push(p),
      setPendingAnswer: (a) => void r.answers.push(`${a.phase}:${a.text}`),
      markActivity: () => void r.state.activity++,
      setStalled: (s) => void r.state.stalled.push(s),
      setCooldownUntil: (at) => void r.cooldowns.push(at),
      setAvailabilityOff: () => void r.state.off++,
    },
  };
  return r;
}

const IDS = { projectId: "p1", documentId: "d1" };
const turn = (r: Rig, over: Partial<Turn> = {}, ctx: () => BuiltContext = () => built()): Turn => ({
  rawQuestion: "  What about attention?  ",
  scope: "document" as ChatScope,
  ids: IDS,
  async buildContext(before, question) {
    r.log.push("build");
    r.built.push({ before, question });
    return ctx();
  },
  ...over,
});

describe("runTurn: the ask flow, pinned (plan 16.6)", () => {
  it("1. saves the user message BEFORE building the context, with exactly the fields it always had", async () => {
    const r = rig();
    await runTurn(r.deps, turn(r));
    expect(r.log.indexOf("save:user:-:complete")).toBeGreaterThan(-1);
    expect(r.log.indexOf("save:user:-:complete")).toBeLessThan(r.log.indexOf("build"));
    expect(r.log.indexOf("build")).toBeLessThan(r.log.indexOf("stream"));
    const user = r.saved[0].message;
    expect(Object.keys(user)).toEqual(["id", "role", "text", "citations", "status", "scope", "createdAt"]); // same keys, same order
    expect(user).toMatchObject({ role: "user", text: "What about attention?", citations: [], status: "complete", scope: "document", createdAt: NOW });
  });

  it("2. a context-build failure saves a local error message, makes no stream call, and returns the question", async () => {
    const r = rig();
    const out = await runTurn(r.deps, { ...turn(r), buildContext: async () => Promise.reject(new Error("pdf store")) });
    expect(out).toBe("What about attention?");
    expect(r.log).not.toContain("stream");
    const a = r.saved[1];
    expect(a.message).toMatchObject({ role: "assistant", origin: "local", text: "", citations: [], status: "error", scope: "document" });
    expect(a.error).toEqual({ code: "server", message: "Scholara could not gather the research for this question, so nothing was sent to the AI. Try again." });
    expect(r.pendings.at(-1)).toBeNull();
    expect(r.state.busy).toBe(false);
  });

  it("3. an abort during the build ends the answer as stopped, saves it, and makes no stream call", async () => {
    const r = rig();
    const out = await runTurn(r.deps, { ...turn(r), buildContext: async () => (r.controllers[0].abort(), built()) });
    expect(r.log).not.toContain("stream");
    expect(r.saved[1].message).toMatchObject({ role: "assistant", origin: "ai", status: "stopped", text: "" });
    expect(out).toBeNull(); // a stopped answer is not an error: the question is not handed back
  });

  it("4. nothing to send saves Scholara's own message, returns null, and makes no stream call", async () => {
    const rep = report({ sent: [], omitted: 3, researchMatched: false });
    const r = rig();
    const out = await runTurn(r.deps, turn(r, {}, () => built({ nothingToSend: true }, rep)));
    expect(out).toBeNull();
    expect(r.log).not.toContain("stream");
    expect(r.saved[1].message).toEqual({ id: "id-2", role: "assistant", origin: "local", text: localReplyText(rep), citations: [], status: "complete", scope: "document", context: { passages: 0, omitted: 3, report: rep }, createdAt: NOW });
    expect(r.pendings.at(-1)).toBeNull();
  });

  it("5. a normal stream reduces every event with the sent passages, and the stored answer is toStoredMessage of the result", async () => {
    const r = rig();
    const out = await runTurn(r.deps, turn(r));
    expect(out).toBeNull();
    let s = sending(initialAnswer());
    for (const e of GOOD) s = reduceAnswer(s, e, report().sent);
    s = endAnswer(s, false);
    expect(r.saved[1].message).toEqual(toStoredMessage(s, { id: "id-2", createdAt: NOW, report: report() }));
    expect(r.saved[1].error).toBeUndefined();
    expect(r.answers).toHaveLength(GOOD.length); // the pending answer is updated once per event
    expect(r.state.activity).toBeGreaterThanOrEqual(GOOD.length);
    expect(r.state.streamBodies[0]).toEqual(built().body); // exactly the built body goes out
    // the stored citation took class and fingerprints from what the BROWSER sent
    expect(r.saved[1].message.citations[0]).toMatchObject({ marker: "P1", cls: "pdf_text", fp: "fp1", sourceTitle: "Attention is all you need" });
  });

  it("6. starts the cooldown for rate_limited, local_limit and busy when retryAfter is present, and for nothing else", async () => {
    for (const code of ["rate_limited", "local_limit", "busy"]) {
      const r = rig({ events: [START, errorEvent(code, { retryAfter: 7 })] });
      await runTurn(r.deps, turn(r));
      expect(r.cooldowns).toEqual([NOW + 7000]);
    }
    for (const [code, extra] of [["rate_limited", {}], ["upstream", { retryAfter: 7 }], ["server", { retryAfter: 7 }]] as const) {
      const r = rig({ events: [START, errorEvent(code, extra)] });
      await runTurn(r.deps, turn(r));
      expect(r.cooldowns).toEqual([]);
    }
  });

  it("7. not_configured marks AI off, and the error is kept with the saved answer", async () => {
    const r = rig({ events: [errorEvent("not_configured")] });
    await runTurn(r.deps, turn(r));
    expect(r.state.off).toBe(1);
    expect(r.saved[1].error).toMatchObject({ code: "not_configured" });
    const other = rig({ events: [errorEvent("server")] });
    await runTurn(other.deps, turn(other));
    expect(other.state.off).toBe(0);
  });

  it("8. returns the question only when the answer failed with no text", async () => {
    const failed = rig({ events: [errorEvent("server")] });
    expect(await runTurn(failed.deps, turn(failed))).toBe("What about attention?");
    const partial = rig({ events: [START, { type: "text", text: "Some words" }, errorEvent("server")] });
    expect(await runTurn(partial.deps, turn(partial))).toBeNull();
    expect(partial.saved[1].message).toMatchObject({ status: "incomplete", text: "Some words" });
    const ok = rig();
    expect(await runTurn(ok.deps, turn(ok))).toBeNull();
  });

  it("9. the busy guard returns the raw question and starts nothing (also for an empty question or no document)", async () => {
    const busy = rig({ busy: true });
    expect(await runTurn(busy.deps, turn(busy))).toBe("  What about attention?  ");
    expect(busy.log).toEqual(["tryStart"]); // nothing created, saved, built, sent; and busy.end not called for a turn that never started
    const empty = rig();
    expect(await runTurn(empty.deps, turn(empty, { rawQuestion: "   " }))).toBe("   ");
    expect(empty.log).toEqual([]);
    const noDoc = rig();
    expect(await runTurn(noDoc.deps, turn(noDoc, { ids: null }))).toBe("  What about attention?  ");
    expect(noDoc.log).toEqual([]);
  });

  it("10. cleanup (busy, request, pending) runs when anything throws", async () => {
    const saveFails = rig({ failSave: true });
    await expect(runTurn(saveFails.deps, turn(saveFails))).rejects.toThrow("save exploded");
    expect(saveFails.state.busy).toBe(false);
    expect(saveFails.log.at(-1)).toBe("busy.end");
    expect(saveFails.pendings.at(-1)).toBeNull();

    const streamThrows = rig({
      events: () =>
        (async function* () {
          yield START;
          throw new Error("stream exploded");
        })(),
    });
    await expect(runTurn(streamThrows.deps, turn(streamThrows))).rejects.toThrow("stream exploded");
    expect(streamThrows.state.busy).toBe(false);
    expect(streamThrows.pendings.at(-1)).toBeNull();
  });

  it("11. creates the conversation once per document, titled with the question; a later turn reuses it", async () => {
    const r = rig();
    await runTurn(r.deps, turn(r));
    expect(r.log.filter((l) => l === "createConversation")).toHaveLength(1);
    expect(r.conv.get("d1")).toBeDefined();
    const c = await r.store.getConversation(r.conv.get("d1")!);
    expect(c).toMatchObject({ projectId: "p1", documentId: "d1", title: "What about attention?" });
    await runTurn(r.deps, turn(r, { rawQuestion: "And its weaknesses?" }));
    expect(r.log.filter((l) => l === "createConversation")).toHaveLength(1); // not created again
    expect((await r.store.getConversation(r.conv.get("d1")!))?.messages).toHaveLength(4);
    // another document gets its own conversation
    await runTurn(r.deps, turn(r, { ids: { projectId: "p1", documentId: "d2" } }));
    expect(r.log.filter((l) => l === "createConversation")).toHaveLength(2);
  });

  it("12. history and the previous question come from the messages BEFORE the new one, and the question is trimmed", async () => {
    const r = rig();
    await runTurn(r.deps, turn(r));
    expect(r.built[0].before).toEqual([]); // the user message just saved is not part of its own history
    expect(r.built[0].question).toBe("What about attention?");
    await runTurn(r.deps, turn(r, { rawQuestion: " Next? " }));
    const before = r.built[1].before;
    expect(before.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(historyFor(before).map((h) => h.role)).toEqual(["user", "assistant"]); // an answered pair becomes history
    expect(r.built[1].question).toBe("Next?");
  });

  it("extra: a user message has no new fields unless extras are given; defaults for the local reply and the stored answer can be replaced", async () => {
    const plain = rig();
    await runTurn(plain.deps, turn(plain));
    expect("synthesis" in plain.saved[0].message).toBe(false);
    const extra = rig();
    await runTurn(extra.deps, turn(extra, { userExtras: { origin: "ai" } }));
    expect(extra.saved[0].message.origin).toBe("ai");
    const custom = rig();
    await runTurn(custom.deps, turn(custom, { localReplyText: () => "custom" }, () => built({ nothingToSend: true })));
    expect(custom.saved[1].message.text).toBe("custom");
  });
});
