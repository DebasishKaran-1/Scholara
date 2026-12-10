import { describe, expect, it } from "vitest";
import { DEFAULT_BUDGET, estimateTokens, MAX_HISTORY_TURN_CHARS, MAX_PASSAGES } from "../lib/ai/budget";
import { packContext, PROMPT_OVERHEAD_TOKENS, RETRIEVAL_NOTE_TOKENS, trimHistory } from "../lib/ai/context";
import { formatUserMessage, SYSTEM_PROMPT } from "../lib/ai/prompt";
import type { ContextPassage } from "../lib/ai/types";

const passage = (i: number, chars = 400, over: Partial<ContextPassage> = {}): { item: ContextPassage; score: number } => ({
  item: { kind: "pdf", label: `Doc ${i}, PDF page ${i}`, text: `p${i} `.padEnd(chars, "x"), ref: { fileId: `pdf-${i}`, page: i, sourceId: "S1" }, ...over },
  score: 100 - i,
});

describe("estimateTokens", () => {
  it("over-estimates: 3.5 characters per token plus 15%", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("x".repeat(350))).toBe(115);
  });
});

describe("packContext", () => {
  it("stays within the input budget and keeps rank order", () => {
    const ranked = Array.from({ length: 200 }, (_, i) => passage(i + 1));
    const p = packContext({ question: "What about attention?", scope: "document", ranked });
    expect(p.estimatedInputTokens).toBeLessThanOrEqual(DEFAULT_BUDGET.maxInputTokens);
    expect(p.included).toBeGreaterThan(5);
    expect(p.included + p.omitted).toBe(200);
    expect(p.body.omitted).toBe(p.omitted);
    expect(p.body.passages.map((x) => x.ref.page)).toEqual(Array.from({ length: p.included }, (_, i) => i + 1));
  });

  it("skips a passage that does not fit and tries smaller ones after it", () => {
    const ranked = [passage(1, 30000), passage(2, 200)];
    const p = packContext({ question: "q", scope: "document", ranked });
    expect(p.body.passages.map((x) => x.ref.page)).toEqual([2]);
    expect(p.omitted).toBe(1);
  });

  it("never exceeds the passage count cap", () => {
    const ranked = Array.from({ length: 100 }, (_, i) => passage(i + 1, 10));
    expect(packContext({ question: "q", scope: "document", ranked }).included).toBeLessThanOrEqual(MAX_PASSAGES);
  });

  it("counts the fixed instructions and the question", () => {
    const p = packContext({ question: "short", scope: "document", ranked: [] });
    // M4-C: room for the retrieval note is always reserved.
    expect(p.estimatedInputTokens).toBe(PROMPT_OVERHEAD_TOKENS + RETRIEVAL_NOTE_TOKENS + estimateTokens("short"));
    expect(PROMPT_OVERHEAD_TOKENS).toBeGreaterThan(estimateTokens(SYSTEM_PROMPT));
  });

  it("respects a smaller configured budget", () => {
    const ranked = Array.from({ length: 50 }, (_, i) => passage(i + 1));
    const small = packContext({ question: "q", scope: "document", ranked, budget: { maxInputTokens: 1500, maxCompletionTokens: 500 } });
    const big = packContext({ question: "q", scope: "document", ranked });
    expect(small.included).toBeLessThan(big.included);
    expect(small.estimatedInputTokens).toBeLessThanOrEqual(1500);
  });

  it("passes the pinned selection first and copies refs", () => {
    const sel = { item: { kind: "selection" as const, label: "Your selection", text: "selected text", ref: { documentId: "d1" } }, score: 0 };
    const p = packContext({ question: "q", scope: "selection", ranked: [sel, passage(1)] });
    expect(p.body.passages[0].kind).toBe("selection");
    expect(p.body.passages[0].ref).not.toBe(sel.item.ref);
  });
});

describe("trimHistory", () => {
  it("keeps the newest turns within the share and shortens long turns", () => {
    const h = Array.from({ length: 10 }, (_, i) => ({ role: (i % 2 ? "assistant" : "user") as "user" | "assistant", text: `turn ${i} `.repeat(400) }));
    const t = trimHistory(h, 1000);
    expect(t.length).toBeGreaterThan(0);
    expect(t.at(-1)!.text.startsWith("turn 9")).toBe(true);
    for (const x of t) expect(x.text.length).toBeLessThanOrEqual(MAX_HISTORY_TURN_CHARS + 1);
    expect(trimHistory(h, 0)).toEqual([]);
  });
});

describe("formatUserMessage", () => {
  it("lays out passages with markers and kind notes, then history, then the question", () => {
    const m = formatUserMessage(
      [
        { marker: "P1", kind: "pdf", label: "A (2020), PDF page 3", text: "text one" },
        { marker: "P2", kind: "draft", label: "Your draft", text: "my words" },
      ],
      [{ role: "user", text: "earlier" }],
      "Why?",
    );
    expect(m).toContain("[P1] (PDF text) A (2020), PDF page 3\ntext one");
    expect(m).toContain("[P2] (your draft)");
    expect(m.indexOf("PASSAGES")).toBeLessThan(m.indexOf("EARLIER"));
    expect(m.trim().endsWith("Why?")).toBe(true);
    expect(formatUserMessage([], [], "q")).toContain("(none");
  });
});
