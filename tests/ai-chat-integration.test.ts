import { describe, expect, it } from "vitest";
import { streamChat } from "../lib/ai/client/chat-client";
import { endAnswer, initialAnswer, reduceAnswer, sending, toStoredMessage } from "../lib/ai/client/chat-state";
import { createMemoryConversationStore } from "../lib/ai/conversation";
import { historyFor } from "../lib/ai/history";
import { buildResearchContext } from "../lib/ai/research-context";
import type { ResearchSnapshot } from "../lib/ai/retrieval/collect";
import { handleChat } from "../lib/ai/server/chat";
import { readConfig } from "../lib/ai/server/config";
import { createLimiter } from "../lib/ai/server/limiter";
import { createMockProvider, type MockScenario } from "../lib/ai/server/mock";
import type { ProviderRequest } from "../lib/ai/server/provider";
import type { Evidence, PdfFile } from "../lib/types";
import { att, cite, project, src, T0 } from "./helpers";

/**
 * End to end in one process: research snapshot → context builder → browser client → POST handler → MockProvider →
 * citation validation → answer reducer → conversation store. No key, no network: fetch is wired to handleChat.
 */

const file = (id: string, sourceId: string): PdfFile => ({ id, sourceId, filename: `${id}.pdf`, size: 1, hash: id, pageCount: 3, importedAt: T0, extraction: { status: "done", updatedAt: T0 } });
const evidence: Evidence = { id: "ev-1", sourceId: "S2", type: "finding", excerpt: "Recurrent models struggle with long-range attention dependencies.", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0, pages: "12" };

const snapshot = (): ResearchSnapshot => ({
  projects: [project("p1", { d1: `<p>Our review of attention ${cite("S1")}.</p>` }), project("p2", { x: "<p>attention elsewhere</p>" })],
  activeDocId: "d1",
  sources: [src("S1", { title: "Attention is all you need", authors: [{ family: "Vaswani" }], year: 2017 }), src("S2", { authors: [{ family: "Bengio" }], year: 2003 }), src("S3", { title: "Attention other project" })],
  attachments: [att("d1", "S1"), att("d1", "S2"), att("x", "S3")],
  evidence: [evidence],
  evidenceLinks: [],
  files: [file("pdf-a", "S1"), file("pdf-c", "S3")],
  readPages: async (id) => (id === "pdf-a" ? ["Page one intro.", "Page two: attention scales quadratically with sequence length.", "Page three."] : ["Other project attention page."]),
});

function server(scenario: MockScenario = "default") {
  const config = readConfig({ AI_PROVIDER: "mock" });
  const limiter = createLimiter(config.limits, config.guard);
  const prompts: ProviderRequest[] = [];
  const provider = createMockProvider({ scenario, onRequest: (r) => prompts.push(r) });
  const fetch = (async (url: string, init: RequestInit) =>
    handleChat(new Request(`http://127.0.0.1:3000${url}`, { ...init, headers: { ...(init.headers as Record<string, string>), host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" } }), {
      config,
      limiter,
      provider,
      log: () => {},
      sleep: async () => {},
    })) as unknown as typeof globalThis.fetch;
  return { fetch, prompts, limiter };
}

async function ask(question: string, scenario: MockScenario = "default", history = [] as ReturnType<typeof historyFor>) {
  const { fetch, prompts } = server(scenario);
  const ctx = await buildResearchContext({ question, scope: "document", snapshot: snapshot(), pdfLibrary: "ready", history });
  let s = sending(initialAnswer());
  for await (const e of streamChat(ctx.body, { fetch })) s = reduceAnswer(s, e, ctx.report.sent);
  return { s: endAnswer(s, false), ctx, prompts };
}

describe("context-aware chat, end to end with the mock", () => {
  it("cites real passages that map to the right record and page, with Scholara's snapshot", async () => {
    const { s, ctx, prompts } = await ask("attention quadratically sequence length");
    expect(s.status).toBe("complete");
    expect(s.mismatch).toBe(false);
    expect(s.citations.length).toBeGreaterThan(0);
    for (const c of s.citations) {
      const sent = ctx.report.sent.find((p) => p.marker === c.marker)!;
      expect(c.ref).toEqual(sent.ref);
      expect(c.quote).toBe(sent.quote);
    }
    expect(ctx.report.sent.some((p) => p.ref.fileId === "pdf-a" && p.ref.page === 2)).toBe(true);
    // Strict project boundary: nothing from p2 reached the model.
    expect(prompts[0].user).not.toMatch(/Other project attention|attention elsewhere/);
  });

  it("drops and flags invented markers and references (A8 T9/T10)", async () => {
    const { s } = await ask("attention", "bad_markers");
    expect(s.citations).toEqual([]);
    expect(s.flags.map((f) => f.reason).sort()).toEqual(["free_text_reference", "unknown_marker"]);
  });

  it("sends history as labels, never as [P#] markers, in its own prompt section", async () => {
    const first = await ask("attention quadratically");
    const store = createMemoryConversationStore();
    const conv = await store.createConversation({ projectId: "p1", documentId: "d1" });
    await store.appendMessage(conv.id, { id: "u1", role: "user", text: "attention quadratically", citations: [], status: "complete", createdAt: 1 });
    await store.appendMessage(conv.id, toStoredMessage(first.s, { id: "a1", createdAt: 2, report: first.ctx.report }));
    const history = historyFor((await store.getConversation(conv.id))!.messages);
    const second = await ask("what about its limits?", "default", history);
    const prompt = second.prompts[0].user;
    const section = prompt.split("EARLIER IN THIS CONVERSATION")[1].split("QUESTION")[0];
    expect(section).toMatch(/\(Your draft|\(Vaswani|\(Bengio/);
    expect(section).not.toMatch(/\[P\d+\]/);
  });

  it.each([
    ["rate_limited", "error", "rate_limited"],
    ["capacity", "error", "capacity"],
    ["server_error", "error", "server"],
    ["non_free_plan", "error", "non_free_plan"],
    ["cutoff", "incomplete", "incomplete"],
    ["stream_error", "incomplete", "incomplete"],
    ["length", "incomplete", undefined],
    ["no_usage", "complete", undefined],
  ] as const)("scenario %s ends as %s", async (scenario, status, code) => {
    const { s } = await ask("attention", scenario);
    expect(s.status).toBe(status);
    expect(s.error?.code).toBe(code);
  });

  it("a rate limit carries the wait and the counter for the countdown", async () => {
    const { s } = await ask("attention", "rate_limited");
    expect(s.error).toMatchObject({ retryAfter: 30 });
    expect(s.error?.counter).toBeDefined();
  });
});
