import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_BUDGET } from "../lib/ai/budget";
import { askContext } from "../lib/ai/client/run-turn";
import type { StoredMessage } from "../lib/ai/conversation";
import type { ResearchSnapshot } from "../lib/ai/retrieval/collect";
import type { ChatScope } from "../lib/ai/types";
import type { DocumentEvidence, Evidence, PdfFile } from "../lib/types";
import { att, cite, project, src, T0 } from "./helpers";

/**
 * M4-D S0 golden test (decision D16): the Ask-mode request, exactly as `useAiChat.send` builds it today.
 *
 * The expected values in tests/golden/ask-context.json were recorded from the UNMODIFIED M4-C code (commit 663063d), before
 * `runTurn` was extracted. They must never change because of M4-D: Ask-mode requests stay byte-identical.
 * To record again (only if an intentional Ask-mode change is approved): UPDATE_GOLDEN=1 npx vitest run tests/ai-ask-golden.test.ts
 */

const GOLDEN = new URL("./golden/ask-context.json", import.meta.url);

const ev = (id: string, sourceId: string, excerpt: string, over: Partial<Evidence> = {}): Evidence => ({
  id,
  sourceId,
  type: "quotation",
  excerpt,
  notes: "",
  tags: [],
  origin: "manual",
  createdAt: T0,
  updatedAt: T0,
  ...over,
});
const pdf = (id: string, sourceId: string, status: PdfFile["extraction"]["status"] = "done"): PdfFile => ({
  id,
  sourceId,
  filename: `${id}.pdf`,
  size: 1,
  hash: id,
  pageCount: 2,
  importedAt: T0,
  extraction: { status, updatedAt: T0 },
});
const link = (documentId: string, evidenceId: string): DocumentEvidence => ({ documentId, evidenceId, addedAt: T0 });

const DOC1 = `<h2>Introduction</h2><p>This review traces neural architectures ${cite("S1")}.</p><p>Second intro paragraph.</p><h2>Methods</h2><p>We compare transformers and recurrent models.</p>`;

function snapshot(): ResearchSnapshot {
  return {
    projects: [project("p1", { d1: DOC1, d2: "<p>Notes about tokenisation and attention budgets.</p>" }), project("p2", { other: "<p>Secret other-project attention draft.</p>" })],
    activeDocId: "d1",
    sources: [
      src("S1", { title: "Attention is all you need", abstract: "Transformers rely on attention.", authors: [{ family: "Vaswani" }], year: 2017 }),
      src("S2", { title: "Recurrent networks", authors: [{ family: "Bengio" }], year: 2003 }),
      src("S9", { title: "Attention in another project" }),
    ],
    attachments: [att("d1", "S1"), att("d2", "S2"), att("other", "S9")],
    evidence: [
      ev("ev-1", "S1", "Self-attention layers are fast to compute in parallel.", { pdf: { fileId: "pdf-1", page: 1 }, pages: "1" }),
      ev("ev-2", "S2", "Recurrent models struggle with long-range dependencies.", { type: "finding", pages: "12" }),
      ev("ev-9", "S9", "Other project attention evidence."),
    ],
    evidenceLinks: [link("d2", "ev-2")],
    files: [pdf("pdf-1", "S1"), pdf("pdf-2", "S1", "no-text"), pdf("pdf-9", "S9")],
    readPages: async (id) => (id === "pdf-1" ? ["Intro text. Self-attention layers are fast to compute in parallel. More text about attention heads.", "Page two about attention training."] : undefined),
  };
}

/** An earlier exchange, so history and the previous question are part of the golden request. */
const before: StoredMessage[] = [
  { id: "u1", role: "user", text: "Tell me about attention", citations: [], status: "complete", scope: "document", createdAt: T0 },
  {
    id: "a1",
    role: "assistant",
    origin: "ai",
    text: "Attention lets a model weigh positions of a sequence. Transformers rely on it.",
    citations: [{ marker: "P1", kind: "pdf", ref: { sourceId: "S1", fileId: "pdf-1", page: 1 }, label: "Vaswani (2017), PDF page 1", at: 40, quote: "Self-attention layers." }],
    status: "complete",
    scope: "document",
    createdAt: T0,
  },
];

const CASES: { name: string; question: string; scope: ChatScope; selection?: string; withHistory: boolean }[] = [
  { name: "document scope, no history", question: "What about attention?", scope: "document", withHistory: false },
  { name: "document scope, with history and previous question", question: "And its weaknesses?", scope: "document", withHistory: true },
  { name: "project scope", question: "Compare recurrent models and attention", scope: "project", withHistory: false },
  { name: "selection scope", question: "Explain this", scope: "selection", selection: "Self-attention layers are fast to compute in parallel.", withHistory: false },
  { name: "nothing matched", question: "zzzz qqqq", scope: "project", withHistory: false },
];

/** The same function `useAiChat.send` uses to build an Ask request (`askContext`), fed the same inputs. */
async function askRequest(c: (typeof CASES)[number]) {
  const ctx = await askContext(
    { getSnapshot: snapshot, getSelection: () => c.selection ?? "", pdfLibrary: "ready" },
    c.scope,
    c.question,
    c.withHistory ? before : [],
    DEFAULT_BUDGET.maxInputTokens,
  );
  return { name: c.name, nothingToSend: ctx.nothingToSend, body: ctx.body, report: ctx.report };
}

describe("Ask-mode request (golden, recorded before the runTurn extraction)", () => {
  it("builds exactly the recorded request body and report for a fixed snapshot", async () => {
    const actual = JSON.parse(JSON.stringify(await Promise.all(CASES.map(askRequest))));
    if (process.env.UPDATE_GOLDEN === "1") writeFileSync(GOLDEN, `${JSON.stringify(actual, null, 2)}\n`);
    const golden = JSON.parse(readFileSync(GOLDEN, "utf8"));
    expect(actual).toEqual(golden);
    expect(JSON.stringify(actual)).toBe(JSON.stringify(golden)); // key order too: the body is byte-identical
  });

  it("covers every Ask scope and both with and without history", () => {
    const golden = JSON.parse(readFileSync(GOLDEN, "utf8")) as { body: { scope: string; history?: unknown[] } }[];
    expect(new Set(golden.map((g) => g.body.scope))).toEqual(new Set(["document", "project", "selection"]));
    expect(golden.some((g) => (g.body.history?.length ?? 0) > 0)).toBe(true);
    expect(golden.some((g) => g.body.history === undefined || g.body.history.length === 0)).toBe(true);
  });
});
