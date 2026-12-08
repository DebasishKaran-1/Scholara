import { describe, expect, it } from "vitest";
import { excerptCandidates, findInPieces, foldPieces, type TextPiece } from "../lib/pdf-highlight";
import { searchPages } from "../lib/pdf-search";

const p = (text: string, lineEnd = false): TextPiece => ({ text, lineEnd });
const slice = (pieces: TextPiece[], r: ReturnType<typeof findInPieces>[number]) =>
  r.startPiece === r.endPiece ? pieces[r.startPiece].text.slice(r.startOffset, r.endOffset) : [pieces[r.startPiece].text.slice(r.startOffset), ...pieces.slice(r.startPiece + 1, r.endPiece).map((x) => x.text), pieces[r.endPiece].text.slice(0, r.endOffset)].join("|");

describe("finding text in the reader's text pieces", () => {
  const pieces = [p("Sleep consolidates memory in healthy adults.", true), p("Participants who slept recalled 20% more words."), p("Sleep matters.")];
  it("returns the exact original characters of each match", () => {
    const r = findInPieces(pieces, "sleep");
    expect(r.map((x) => slice(pieces, x))).toEqual(["Sleep", "Sleep"]);
    expect(r.map((x) => x.startPiece)).toEqual([0, 2]);
  });
  it("matches a phrase across a line end, as one space", () => {
    const r = findInPieces(pieces, "healthy adults. participants who");
    expect(r).toHaveLength(1);
    expect(r[0].startPiece).toBe(0);
    expect(r[0].endPiece).toBe(1);
    expect(slice(pieces, r[0])).toBe("healthy adults.|Participants who");
  });
  it("ignores case and accents but points at the accented original", () => {
    const ps = [p("Le Résumé of REM")];
    const r = findInPieces(ps, "resume");
    expect(slice(ps, r[0])).toBe("Résumé");
  });
  it("matches across two pieces on one line with no separator", () => {
    const ps = [p("under"), p("graduate students")];
    const r = findInPieces(ps, "undergraduate");
    expect(slice(ps, r[0])).toBe("under|graduate");
  });
  it("blank query and no hit give nothing", () => {
    expect(findInPieces(pieces, "  ")).toEqual([]);
    expect(findInPieces(pieces, "zebra")).toEqual([]);
  });
  it("collapses runs of whitespace and soft hyphens like the search does", () => {
    const ps = [p("co­operation   works")];
    expect(findInPieces(ps, "cooperation works")).toHaveLength(1);
    expect(foldPieces(ps).folded).toBe("cooperation works");
  });
  it("finds the same matches, in the same order, as the page search does on the equivalent extracted text", () => {
    const text = pieces.map((x) => x.text + (x.lineEnd ? "\n" : "")).join("");
    for (const q of ["sleep", "s", "the", "words. sleep", "adults", "Participants who slept"]) {
      expect(findInPieces(pieces, q).length, q).toBe(searchPages([text], q).matches.length);
    }
  });
  it("is capped", () => {
    expect(findInPieces([p("a ".repeat(900))], "a", 500)).toHaveLength(500);
  });
});

describe("what to highlight when opening evidence", () => {
  it("prefers the whole excerpt, then its first words if it was edited", () => {
    expect(excerptCandidates("one two three")).toEqual(["one two three"]);
    const long = Array.from({ length: 20 }, (_, i) => `w${i}`).join(" ");
    expect(excerptCandidates(long)).toEqual([long, "w0 w1 w2 w3 w4 w5 w6 w7 w8 w9 w10 w11", "w0 w1 w2 w3 w4 w5"]);
    expect(excerptCandidates("   ")).toEqual([]);
  });
});
