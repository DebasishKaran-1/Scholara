import { describe, expect, it } from "vitest";
import { clampTitle, createMemoryConversationStore, SCHEMA_VERSION, SOURCE_TITLE_CHARS, SOURCE_TITLE_MAX_STORED, validConversation, type StoredMessage } from "../lib/ai/conversation";
import { changeStates } from "../lib/ai/grounding/display";
import { fingerprint } from "../lib/ai/grounding/fingerprint";
import { buildResearchContext } from "../lib/ai/research-context";
import type { ResearchSnapshot } from "../lib/ai/retrieval/collect";
import { EventDecoder } from "../lib/ai/events";
import { handleChat } from "../lib/ai/server/chat";
import { readConfig } from "../lib/ai/server/config";
import { createLimiter } from "../lib/ai/server/limiter";
import { createMockProvider } from "../lib/ai/server/mock";
import type { Evidence } from "../lib/types";
import { att, cite, project, src, T0 } from "./helpers";
import { M4B_ANSWER, m4bValidConversation } from "./m4b-frozen";

/** Review follow-up: sourceTitle bounds, AC8 (change detection, immutability, nothing reaches the server), AC14 (round trip). */

const conv = (messages: unknown[]) => ({ id: "c1", schemaVersion: SCHEMA_VERSION, projectId: "p1", title: "t", createdAt: 1, updatedAt: 1, messages });
const m4c = (sourceTitle: string): StoredMessage => ({
  id: "m-new",
  role: "assistant",
  origin: "ai",
  text: "Claim one is cited. Another is cited too.",
  citations: [{ marker: "P1", kind: "evidence", ref: { sourceId: "S1", evidenceId: "e1" }, label: "Lee (2020), p. 4", at: 21, from: 0, quote: "The excerpt.", passage: "The excerpt. More of it.", cls: "source_quotation", fp: fingerprint("The excerpt."), fieldFp: fingerprint("The excerpt."), sourceTitle, fileHash: "a".repeat(64) }],
  statements: [{ from: 0, to: 21, cls: "cited", markers: ["P1"], sentences: 1, checks: [{ code: "figure_not_found", text: "9" }] }],
  status: "complete",
  scope: "document",
  context: { passages: 1, omitted: 0 },
  createdAt: 5,
});

describe("sourceTitle is bounded when recorded and when validated", () => {
  it("clampTitle: collapses whitespace and cuts at the limit, at the boundaries", () => {
    expect(SOURCE_TITLE_CHARS).toBe(300);
    expect(clampTitle("a".repeat(299))).toHaveLength(299);
    expect(clampTitle("a".repeat(300))).toHaveLength(300);
    expect(clampTitle("a".repeat(301))).toHaveLength(300);
    expect(clampTitle("a".repeat(5000))).toHaveLength(300);
    expect(clampTitle("  a \n\t b  ")).toBe("a b");
    expect(clampTitle("")).toBe("");
  });
  it("the validator accepts up to 600 stored characters and rejects more (never refuses a clamped title)", () => {
    expect(SOURCE_TITLE_MAX_STORED).toBe(600);
    expect(validConversation(conv([m4c("t".repeat(300))]))).toBe(true);
    expect(validConversation(conv([m4c("t".repeat(600))]))).toBe(true);
    expect(validConversation(conv([m4c("t".repeat(601))]))).toBe(false);
  });
  it("a source with a 5,000-character title gives a stored answer that still saves, exports and imports", async () => {
    const long = `Title ${"very long ".repeat(500)}`;
    const ev: Evidence = { id: "ev-1", sourceId: "S1", type: "quotation", excerpt: "Attention is all you need for translation.", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 };
    const snap: ResearchSnapshot = { projects: [project("p1", { d1: `<p>Attention ${cite("S1")}.</p>` })], activeDocId: "d1", sources: [src("S1", { title: long, authors: [{ family: "Vaswani" }], year: 2017 })], attachments: [att("d1", "S1")], evidence: [ev], evidenceLinks: [], files: [], readPages: async () => undefined };
    const ctx = await buildResearchContext({ question: "attention translation", scope: "document", snapshot: snap, pdfLibrary: "ready" });
    const titles = ctx.report.sent.map((p) => p.sourceTitle).filter((t): t is string => !!t);
    expect(titles.length).toBeGreaterThan(0);
    for (const t of titles) expect(t.length).toBeLessThanOrEqual(SOURCE_TITLE_CHARS);
    const store = createMemoryConversationStore();
    const c = await store.createConversation({ projectId: "p1" });
    await store.appendMessage(c.id, m4c(titles[0])); // does not throw
    const exported = JSON.parse(JSON.stringify(await store.exportAll()));
    expect((await createMemoryConversationStore().importAll(exported)).rejected).toBe(0);
  });
  it("the live title is cut the same way before comparing, so an unedited long title is 'unchanged'", () => {
    const long = "x".repeat(2000);
    const c = { sourceTitle: clampTitle(long) };
    expect(changeStates(c, { sourceTitle: long }).details).toBe("unchanged");
    expect(changeStates(c, { sourceTitle: `edited ${long}` }).details).toBe("changed");
    expect(changeStates(c, { sourceTitle: long.slice(0, 1999) }).details).toBe("unchanged"); // documented limit: only the first 300 characters are compared
  });
});

describe("AC8: change detection, immutability, and nothing reaches the server", () => {
  const ev = { excerpt: "The quoted excerpt.", notes: "A margin note.", type: "quotation" as const };
  const c = { fieldFp: fingerprint(ev.excerpt), sourceTitle: "Title", fileHash: "h1", cls: "source_quotation" as const };
  it("a tag-only (or notes-only) edit gives no passage warning", () => {
    const edited = { ...ev, tags: ["new-tag", "another"], notes: "completely different margin note" };
    expect(changeStates(c, { evidence: edited, sourceTitle: "Title", fileHash: "h1" })).toEqual({ content: "unchanged", details: "unchanged", pdf: "unchanged" });
  });
  it("content, source details and the PDF file are reported separately", () => {
    expect(changeStates(c, { evidence: { ...ev, excerpt: "Changed." }, sourceTitle: "Title", fileHash: "h1" })).toEqual({ content: "changed", details: "unchanged", pdf: "unchanged" });
    expect(changeStates(c, { evidence: ev, sourceTitle: "Other", fileHash: "h1" })).toEqual({ content: "unchanged", details: "changed", pdf: "unchanged" });
    expect(changeStates(c, { evidence: ev, sourceTitle: "Title", fileHash: "h2" })).toEqual({ content: "unchanged", details: "unchanged", pdf: "changed" });
  });
  it("detecting a change leaves the stored answer byte-identical and never touches the live record", () => {
    const m = m4c("Title");
    const before = JSON.stringify(m);
    const live = Object.freeze({ ...ev });
    for (const l of [{ evidence: live }, { evidence: Object.freeze({ ...ev, excerpt: "Changed." }), sourceTitle: "Other", fileHash: "zz" }]) changeStates(m.citations[0], l);
    expect(JSON.stringify(m)).toBe(before);
    expect(m.citations[0].passage).toBe("The excerpt. More of it.");
  });
  it("fingerprints, titles and hashes forged into a request never reach the model or come back in the stream", async () => {
    const config = readConfig({ AI_PROVIDER: "mock" });
    const prompts: string[] = [];
    const body = { question: "What?", scope: "document", history: [], omitted: 0, passages: [{ kind: "evidence", cls: "source_quotation", label: "L", text: "Some passage text.", ref: { sourceId: "S1", evidenceId: "e1" }, fp: "deadbeef", fieldFp: "deadbeef", sourceTitle: "FORGED-TITLE", fileHash: "FORGED-HASH" }] };
    const res = await handleChat(new Request("http://127.0.0.1:3000/api/ai/chat", { method: "POST", headers: { "content-type": "application/json", host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" }, body: JSON.stringify(body) }), {
      config, limiter: createLimiter(config.limits, config.guard), provider: createMockProvider({ scenario: "grounded", onRequest: (r) => prompts.push(r.user) }), log: () => {}, sleep: async () => {},
    });
    const text = await res.text();
    const events = JSON.stringify([...new EventDecoder().push(text)]);
    for (const s of ["deadbeef", "FORGED-TITLE", "FORGED-HASH"]) {
      expect(prompts.join("\n")).not.toContain(s);
      expect(events).not.toContain(s);
    }
  });
});

describe("AC14: M4-B messages are unchanged by load, export and import; schema version stays 1", () => {
  it("round trip through the store, a JSON export file and a fresh store", async () => {
    const a = createMemoryConversationStore();
    const c = await a.createConversation({ projectId: "p1", title: "Legacy and new" });
    await a.appendMessage(c.id, structuredClone(M4B_ANSWER) as StoredMessage);
    await a.appendMessage(c.id, m4c("Title"));
    const loaded = await a.getConversation(c.id);
    expect(loaded?.messages[0]).toEqual(M4B_ANSWER); // unchanged after load
    expect(loaded?.messages[0].statements).toBeUndefined(); // so the M4-B (legacy) view is used
    const file = JSON.parse(JSON.stringify(await a.exportAll()));
    expect(file.schemaVersion).toBe(1);
    expect(SCHEMA_VERSION).toBe(1);
    expect(m4bValidConversation(file.conversations[0])).toBe(true); // an M4-B build would still accept the M4-C export
    const b = createMemoryConversationStore();
    expect(await b.importAll(file)).toEqual({ added: 1, skipped: 0, rejected: 0 });
    const again = await b.getConversation(c.id);
    expect(again?.messages).toEqual(loaded?.messages);
    expect(again?.messages[0]).toEqual(M4B_ANSWER);
    expect(await b.importAll(file)).toEqual({ added: 0, skipped: 1, rejected: 0 }); // importing twice changes nothing
    expect(await b.getConversation(c.id)).toEqual(again);
  });
  it("an M4-B export file imports and keeps its message as it was", async () => {
    const legacy = { format: "scholara-ai-conversations", schemaVersion: 1, exportedAt: 1, conversations: [conv([M4B_ANSWER])] };
    const s = createMemoryConversationStore();
    expect((await s.importAll(legacy)).added).toBe(1);
    expect((await s.getConversation("c1"))?.messages[0]).toEqual(M4B_ANSWER);
  });
});
