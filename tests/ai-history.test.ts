import { describe, expect, it } from "vitest";
import type { StoredMessage } from "../lib/ai/conversation";
import { answerWithLabels, historyFor, previousQuestion } from "../lib/ai/history";

/** M4-B conversation history: labels instead of markers, failed and local turns left out. */

let n = 0;
const user = (text: string): StoredMessage => ({ id: `u${n++}`, role: "user", text, citations: [], status: "complete", createdAt: n });
const answer = (text: string, over: Partial<StoredMessage> = {}): StoredMessage => ({ id: `a${n++}`, role: "assistant", text, citations: [], status: "complete", createdAt: n, origin: "ai", ...over });
const cit = (at: number, label: string, marker = "P1") => ({ marker, kind: "pdf" as const, ref: { sourceId: "S1", fileId: "f", page: 4 }, label, at, quote: "q" });

describe("answerWithLabels", () => {
  it("writes each citation out as its label at the cited position, combining citations at one position", () => {
    const m = answer("Attention is quadratic. It is fast.", { citations: [cit(23, "Vaswani et al. (2017), PDF page 4"), cit(23, "Bengio (2003)"), cit(35, "Vaswani et al. (2017), PDF page 4")] });
    expect(answerWithLabels(m)).toBe("Attention is quadratic. (Vaswani et al. (2017), PDF page 4; Bengio (2003)) It is fast. (Vaswani et al. (2017), PDF page 4)");
  });

  it("never contains a [P#] marker", () => {
    expect(answerWithLabels(answer("Stray [P3] marker [P12].", { citations: [cit(5, "L")] }))).not.toMatch(/\[P\d+\]/);
  });

  it("clamps out-of-range offsets", () => {
    expect(answerWithLabels(answer("abc", { citations: [cit(99, "L"), cit(-4, "M")] }))).toBe("(M)abc (L)");
  });
});

describe("historyFor", () => {
  it("pairs questions with usable answers and leaves out failed, local and unanswered turns with their question", () => {
    const msgs = [
      user("q1"),
      answer("a1"),
      user("q2"),
      answer("", { status: "error" }),
      user("q3"),
      answer("Nothing matched.", { origin: "local" }),
      user("q4"),
      answer("partial", { status: "stopped" }),
      user("q5 pending"),
    ];
    expect(historyFor(msgs)).toEqual([
      { role: "user", text: "q1" },
      { role: "assistant", text: "a1" },
      { role: "user", text: "q4" },
      { role: "assistant", text: "partial (answer incomplete)" },
    ]);
  });

  it("is empty for a new conversation", () => {
    expect(historyFor([])).toEqual([]);
  });

  it("previousQuestion is the latest user message", () => {
    expect(previousQuestion([user("first"), answer("x"), user("second")])).toBe("second");
    expect(previousQuestion([])).toBeUndefined();
  });
});
