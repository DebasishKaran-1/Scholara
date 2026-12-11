import { getSchema, Node } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { Node as PMNode } from "@tiptap/pm/model";
import { describe, expect, it } from "vitest";
import { AiAssisted } from "../components/editor/ai-assisted";
import type { StoredCitation, StoredMessage } from "../lib/ai/conversation";
import { AI_MARK, planInsertion } from "../lib/ai/insert/plan";

/** M4-E E1: insert an answer or synthesis into the document with real citations, marked as AI-assisted. */

// The real Citation node needs the app's path aliases; this has the same name, group and attributes.
const Citation = Node.create({ name: "citation", group: "inline", inline: true, atom: true, addAttributes: () => ({ ids: { default: [] }, locators: { default: {} }, mode: { default: "parenthetical" }, label: { default: null } }) });
const schema = getSchema([StarterKit.configure({ heading: { levels: [1, 2, 3] } }), Citation, AiAssisted]);
const cit = (marker: string, sourceId: string | undefined, at: number, over: Partial<StoredCitation> = {}): StoredCitation => ({ marker, kind: sourceId ? "evidence" : "draft", ref: sourceId ? { sourceId } : {}, label: sourceId ? `Label ${sourceId}` : "Your draft", at, quote: "q", ...over });
const live = new Set(["S1", "S2", "S3"]);
const plan = (m: Pick<StoredMessage, "text" | "citations" | "sections">) => planInsertion(m, (id) => live.has(id));
const flat = (nodes: { type: string; text?: string; content?: unknown[] }[]): { type: string; text?: string; attrs?: Record<string, unknown>; marks?: { type: string }[] }[] =>
  nodes.flatMap((n) => (n.content ? flat(n.content as never) : [n as never]));

describe("E1-AC1 real citations", () => {
  it("a resolvable source becomes a citation node pointing at that source id; the marker never reaches the text", () => {
    const p = plan({ text: "Attention is quadratic .", citations: [cit("P1", "S1", 23)] });
    const c = flat(p.content).filter((n) => n.type === "citation");
    expect(c).toHaveLength(1);
    expect(c[0].attrs).toMatchObject({ ids: ["S1"], mode: "parenthetical" });
    expect(flat(p.content).map((n) => n.text ?? "").join("")).toBe("Attention is quadratic.");
    expect(p).toMatchObject({ linked: 1, unlinked: 0 });
  });
  it("citations at one position merge into one node; a PDF page becomes the locator", () => {
    const p = plan({ text: "Both agree .", citations: [cit("P1", "S1", 11, { ref: { sourceId: "S1", page: 4 } }), cit("P2", "S2", 11), cit("P3", "S1", 11)] });
    const c = flat(p.content).filter((n) => n.type === "citation");
    expect(c).toHaveLength(1);
    expect(c[0].attrs).toMatchObject({ ids: ["S1", "S2"], locators: { S1: "4" } });
  });
  it("a citation without a live source id is plain text with a visible note, never a citation node", () => {
    const p = plan({ text: "From my draft . And a deleted one .", citations: [cit("P1", undefined, 15), cit("P2", "S9", 34, { label: "Gone (2001)" })] });
    const f = flat(p.content);
    expect(f.some((n) => n.type === "citation")).toBe(false);
    const t = f.map((n) => n.text ?? "").join("");
    expect(t).toContain("(Your draft: not linked to a source)");
    expect(t).toContain("(Gone (2001): not linked to a source)");
    expect(p).toMatchObject({ linked: 0, unlinked: 2 });
  });
  it("property: every produced citation id resolves, over many random messages", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let i = 0; i < 300; i++) {
      const text = Array.from({ length: 1 + Math.floor(rnd() * 5) }, (_, k) => `Sentence ${k} here .`).join(" ");
      const citations = Array.from({ length: Math.floor(rnd() * 6) }, (_, k) => cit(`P${k}`, ["S1", "S2", "S3", "S9", undefined][Math.floor(rnd() * 5)], Math.max(1, Math.floor(rnd() * text.length))));
      const p = plan({ text, citations });
      for (const n of flat(p.content)) if (n.type === "citation") for (const id of n.attrs!.ids as string[]) expect(live.has(id)).toBe(true);
      expect(() => PMNode.fromJSON(schema, { type: "doc", content: p.content }).check()).not.toThrow();
    }
  });
});

describe("structure and marking (E1-AC3)", () => {
  it("every text node and citation carries the AI-assisted mark", () => {
    const p = plan({ text: "A claim .\n\nAnother claim .", citations: [cit("P1", "S1", 8), cit("P2", "S2", 24)] });
    expect(p.content).toHaveLength(2);
    for (const n of flat(p.content)) expect(n.marks).toEqual([{ type: AI_MARK }]);
  });
  it("sections become headings (marked) followed by their paragraphs", () => {
    const text = "Both agree .\nOne differs .";
    const p = plan({ text, citations: [cit("P1", "S1", 11)], sections: [{ id: "common", title: "Common findings", at: 0 }, { id: "differences", title: "Differences and conflicts", at: 13 }] });
    expect(p.content.map((n) => n.type)).toEqual(["heading", "paragraph", "heading", "paragraph"]);
    expect(p.content[0].content![0].text).toBe("Common findings");
    expect(p.content[0].content![0].marks).toEqual([{ type: AI_MARK }]);
  });
  it("is accepted by the real editor schema and round-trips the mark through its spec", () => {
    const p = plan({ text: "Alpha .", citations: [cit("P1", "S1", 6)], sections: [{ id: "common", title: "Common findings", at: 0 }] });
    const doc = PMNode.fromJSON(schema, { type: "doc", content: p.content });
    doc.check();
    expect(schema.marks[AI_MARK]).toBeDefined();
    expect(doc.textContent).toContain("Alpha");
  });
  it("empty text plans nothing", () => {
    expect(plan({ text: "   ", citations: [] }).content).toEqual([]);
  });
});
