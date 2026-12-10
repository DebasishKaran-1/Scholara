import { describe, expect, it } from "vitest";
import { citationDisplayState, createCitationTracker, findFreeTextReferences, type LiveLibrary, MarkerParser } from "../lib/ai/citations";
import { buildManifest, buildPrompt } from "../lib/ai/server/passages";
import { isEvidenceKind, type AiEvent, type ContextPassage } from "../lib/ai/types";
import type { Evidence, PdfFile } from "../lib/types";
import { src, T0 } from "./helpers";

/** Tests T1–T10 of approved decision A8 (Revision 3). Mock data only; no network. */

const passages: ContextPassage[] = [
  { kind: "pdf", label: "Vaswani (2017), PDF page 4", text: "Attention scales quadratically.", ref: { sourceId: "S1", fileId: "pdf-a", page: 4 } },
  { kind: "pdf", label: "Bengio (2003), PDF page 12", text: "Neural language models generalise.", ref: { sourceId: "S2", fileId: "pdf-b", page: 12 } },
  { kind: "pdf", label: "Vaswani (2017), PDF page 9", text: "Long page, first part.", ref: { sourceId: "S1", fileId: "pdf-a", page: 9 } },
  { kind: "pdf", label: "Vaswani (2017), PDF page 9", text: "Long page, second part.", ref: { sourceId: "S1", fileId: "pdf-a", page: 9 } },
  { kind: "draft", label: "Your draft “Essay”", text: "I argue attention is enough.", ref: { documentId: "d1" } },
  { kind: "note", label: "Your note on Vaswani (2017)", text: "Check the scaling claim.", ref: { sourceId: "S1", evidenceId: "ev-1" } },
  { kind: "evidence", label: "Vaswani (2017), p. 4", text: "A quoted line.", ref: { sourceId: "S1", evidenceId: "ev-1" } },
];
const manifest = buildManifest(passages);

const run = (chunks: string[]) => {
  const t = createCitationTracker(manifest);
  const events: AiEvent[] = [];
  for (const c of chunks) events.push(...t.push(c));
  events.push(...t.end());
  return { events, text: t.text, cited: t.cited };
};
const citations = (ev: AiEvent[]) => ev.filter((e): e is Extract<AiEvent, { type: "citation" }> => e.type === "citation");
const flags = (ev: AiEvent[]) => ev.filter((e): e is Extract<AiEvent, { type: "flag" }> => e.type === "flag");

describe("manifest and prompt", () => {
  it("numbers passages P1..Pn in order and copies refs", () => {
    expect([...manifest.keys()]).toEqual(["P1", "P2", "P3", "P4", "P5", "P6", "P7"]);
    expect(manifest.get("P2")!.ref).toEqual(passages[1].ref);
    expect(manifest.get("P2")!.ref).not.toBe(passages[1].ref);
    const p = buildPrompt(manifest, [], "Why?");
    expect(p.user).toContain("[P1] (PDF text) Vaswani (2017), PDF page 4"); // M4-C: the heading names the passage class
    expect(p.system).toContain("[P3]");
  });
});

describe("A8 citation tests", () => {
  it("T1: several citations in one answer map to the right file and page across different PDFs", () => {
    const { events } = run(["Attention is costly [P1]. Language models generalise [P2]."]);
    expect(citations(events).map((c) => [c.ref.fileId, c.ref.page, c.ref.sourceId])).toEqual([
      ["pdf-a", 4, "S1"],
      ["pdf-b", 12, "S2"],
    ]);
  });

  it("T2: a page split into several passages maps both to the same page; one claim can cite several passages", () => {
    const { events, text } = run(["The paper says two things [P3][P4]."]);
    const c = citations(events);
    expect(c.map((x) => x.marker)).toEqual(["P3", "P4"]);
    expect(c.every((x) => x.ref.page === 9 && x.ref.fileId === "pdf-a")).toBe(true);
    expect(c[0].at).toBe(c[1].at);
    expect(text).toBe("The paper says two things .");
  });

  it("T3: markers split across chunks, adjacent markers, malformed markers and first/last passage boundaries", () => {
    const split = run(["Claim [", "P", "7", "] and [P1", "]."]);
    expect(citations(split.events).map((c) => c.marker)).toEqual(["P7", "P1"]);
    expect(split.text).toBe("Claim  and .");
    const bad = run(["x [P] y [P-1] z [Pabc] w [P0] v [P8]"]);
    expect(citations(bad.events)).toEqual([]);
    expect(flags(bad.events).map((f) => [f.reason, f.raw])).toEqual([
      ["malformed_marker", "[P]"],
      ["malformed_marker", "[P-1]"],
      ["malformed_marker", "[Pabc]"],
      ["unknown_marker", "[P0]"],
      ["unknown_marker", "[P8]"],
    ]);
    // Ordinary brackets are text.
    expect(run(["see [1] and [a, b] and [ P1 ]"]).text).toBe("see [1] and [a, b] and [ P1 ]");
    // A lone "[" at the end of the stream is flushed as text.
    expect(run(["ends with ["]).text).toBe("ends with [");
    // Leading zeros map to the same passage.
    expect(citations(run(["x [P01]"]).events)[0].marker).toBe("P1");
  });

  it("T4: deleted source, missing evidence and removed PDF are reported in their own states, never redirected", () => {
    const evidence: Evidence[] = [{ id: "ev-1", sourceId: "S1", type: "quotation", excerpt: "q", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 }];
    const files: PdfFile[] = [{ id: "pdf-b", sourceId: "S2", filename: "b.pdf", size: 1, hash: "h", pageCount: 20, importedAt: T0, extraction: { status: "done", updatedAt: T0 } }];
    const lib: LiveLibrary = { sources: [src("S1", { deletedAt: 5 }), src("S2")], evidence, files, filesReady: true };
    expect(citationDisplayState({ sourceId: "S1", fileId: "pdf-a", page: 4 }, lib)).toBe("deleted");
    expect(citationDisplayState({ sourceId: "S2", fileId: "pdf-b", page: 12 }, lib)).toBe("ok");
    expect(citationDisplayState({ sourceId: "S2", fileId: "pdf-gone", page: 1 }, lib)).toBe("pdf-removed");
    expect(citationDisplayState({ sourceId: "S2", fileId: "pdf-gone", page: 1 }, { ...lib, filesReady: false })).toBe("ok");
    expect(citationDisplayState({ sourceId: "S1", evidenceId: "ev-missing" }, lib)).toBe("missing");
    expect(citationDisplayState({ sourceId: "NOPE" }, lib)).toBe("missing");
    expect(citationDisplayState({ documentId: "d1" }, lib)).toBe("ok");
  });

  it("T5: page numbers come only from the manifest; page numbers the model writes are flagged", () => {
    const { events } = run(["Quadratic cost, see p. 12 [P1]."]);
    expect(citations(events)[0].ref.page).toBe(4);
    expect(flags(events).map((f) => [f.reason, f.raw])).toEqual([["free_text_page", "p. 12"]]);
  });

  it("T6: streamed citation events arrive in order, attached to the preceding text; a cut-off stream keeps only validated ones", () => {
    const chunks = ["First claim", " [P", "1]. Second", " claim [P2", "]. Third [P"];
    const { events } = run(chunks);
    const order = events.filter((e) => e.type === "citation").map((e) => (e as { marker: string }).marker); // M4-C: statement events are also streamed; this checks the citations
    expect(order).toEqual(["P1", "P2"]);
    const c = citations(events);
    const text = events.filter((e) => e.type === "text").map((e) => (e as { text: string }).text).join("");
    expect(text.slice(0, c[0].at)).toBe("First claim ");
    expect(text.slice(0, c[1].at)).toBe("First claim . Second claim ");
    // The unfinished "[P" at the cut is flushed as plain text, not as a citation.
    expect(text.endsWith("Third [P")).toBe(true);
  });

  it("T7: a structurally valid citation is not evidence of support; nothing marks it as 'supported'", () => {
    const { events } = run(["The moon is made of cheese [P1]."]);
    const c = citations(events)[0];
    expect(c.marker).toBe("P1");
    expect(Object.keys(c).sort()).toEqual(["at", "from", "kind", "label", "marker", "ref", "seq", "type"]); // M4-C adds seq and from; still no class, no support flag
    expect(JSON.stringify(events)).not.toMatch(/support|verified/i);
  });

  it("T8: citations of the draft or of notes keep their kind and are not evidence", () => {
    const { events } = run(["As you wrote [P5], and your note says [P6], and the excerpt [P7]."]);
    const c = citations(events);
    expect(c.map((x) => x.kind)).toEqual(["draft", "note", "evidence"]);
    expect(c.filter((x) => isEvidenceKind(x.kind)).map((x) => x.marker)).toEqual(["P7"]);
  });

  it("T9: unknown markers and markers from another request's manifest are rejected", () => {
    const other = buildManifest(passages.slice(0, 2));
    const t = createCitationTracker(other);
    const ev = [...t.push("From before [P5] and [P2]."), ...t.end()];
    expect(citations(ev).map((c) => c.marker)).toEqual(["P2"]);
    expect(flags(ev)).toEqual([{ type: "flag", seq: 1, reason: "unknown_marker", raw: "[P5]", at: 12 }]);
  });

  it("T10: invented author-year references are flagged as unverified", () => {
    const { events } = run(["Prior work agrees (Smith, 2020). Also (Jones et al., 2019, p. 4) and (Lee & Kim 2021)."]);
    expect(flags(events).map((f) => f.raw)).toEqual(["(Smith, 2020)", "(Jones et al., 2019, p. 4)", "(Lee & Kim 2021)"]);
    expect(citations(events)).toEqual([]);
  });
});

describe("MarkerParser", () => {
  it("holds back only a possible marker, then resolves it", () => {
    const p = new MarkerParser();
    expect(p.push("abc [P12")).toEqual([{ type: "text", text: "abc " }]);
    expect(p.push("3")).toEqual([]);
    expect(p.push("] x")).toEqual([
      { type: "marker", marker: "P123", raw: "[P123]" },
      { type: "text", text: " x" },
    ]);
    // Five digits is not a marker.
    const q = new MarkerParser();
    expect([...q.push("[P12345] y"), ...q.end()]).toEqual([
      { type: "malformed", raw: "[P12345]" },
      { type: "text", text: " y" },
    ]);
  });

  it("finds free-text references with their offsets", () => {
    expect(findFreeTextReferences("see pp. 3-5 and (Turing, 1950)")).toEqual([
      { reason: "free_text_page", raw: "pp. 3-5", at: 11 },
      { reason: "free_text_reference", raw: "(Turing, 1950)", at: 30 },
    ]);
  });
});
