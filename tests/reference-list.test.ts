import { describe, expect, it } from "vitest";
import { buildReferenceList, compareReferences, referencesHtml, referencesPlainText } from "../lib/reference-list";
import { softDeleteSource } from "../lib/sources";
import { src } from "./helpers";

const a = (given: string, family: string) => ({ given, family });
const cite = (...ids: string[]) => `<span data-citation="${ids.join(" ")}">x</span>`;
const doc = (...citations: string[]) => `<p>${citations.join(" text ")}</p>`;
const lookupOf = (...list: ReturnType<typeof src>[]) => (id: string) => list.find((s) => s.id === id);
const ids = (html: string, ...list: ReturnType<typeof src>[]) => buildReferenceList(html, lookupOf(...list)).entries.map((e) => e.id);

const smith = src("smith", { authors: [a("John", "Smith")], year: 2020, title: "Zeta" });
const smithB = src("smithB", { authors: [a("John", "Smith"), a("Ann", "Jones")], year: 2019, title: "Beta" });
const adams = src("adams", { authors: [a("Ann", "Adams")], year: 2021, title: "Alpha" });

describe("which sources appear", () => {
  it("only cited sources, once each, however often they are cited", () => {
    const html = doc(cite("smith"), cite("smith"), cite("adams", "smith"));
    expect(ids(html, smith, adams, smithB)).toEqual(["adams", "smith"]);
  });
  it("an attached but uncited source is excluded (the list reads citations only)", () => {
    expect(ids(doc(cite("adams")), smith, adams)).toEqual(["adams"]);
  });
  it("no citations is an empty list", () => {
    const r = buildReferenceList("<p>No citations</p>", lookupOf(smith));
    expect(r.entries).toEqual([]);
    expect(r.unresolved).toEqual([]);
  });
  it("a cited id with no record is reported as unresolved, not guessed", () => {
    const r = buildReferenceList(doc(cite("ghost", "adams")), lookupOf(adams));
    expect(r.entries.map((e) => e.id)).toEqual(["adams"]);
    expect(r.unresolved).toEqual(["ghost"]);
  });
  it("prose that mentions data-citation is not a citation", () => {
    expect(ids("<p>the attribute data-citation=&quot;smith&quot;</p>", smith)).toEqual([]);
  });
  it("a deleted but cited source keeps its reference and is flagged", () => {
    const [gone] = softDeleteSource([smith], "smith", 5);
    const e = buildReferenceList(doc(cite("smith")), lookupOf(gone)).entries[0];
    expect(e.deleted).toBe(true);
    expect(e.text).toContain("Smith, J.");
  });
  it("reflects the latest metadata", () => {
    const edited = { ...smith, year: 1999, authors: [a("Jane", "Smythe")] };
    expect(buildReferenceList(doc(cite("smith")), lookupOf(edited)).entries[0].text).toBe("Smythe, J. (1999). Zeta.");
  });
  it("keeps source identity", () => expect(buildReferenceList(doc(cite("adams")), lookupOf(adams)).entries[0].source).toBe(adams));
});

describe("APA ordering", () => {
  it("sorts by first author family name, not by the rendered string", () => {
    const zed = src("zed", { authors: [a("Al", "Zed")], year: 2000 });
    const mac = src("mac", { authors: [a("B", "MacDonald")], year: 2000 });
    const mc = src("mc", { authors: [a("B", "McDonald")], year: 2000 });
    expect(ids(doc(cite("zed", "mc", "mac", "adams")), zed, mac, mc, adams)).toEqual(["adams", "mac", "mc", "zed"]);
  });
  it("ignores case, accents, spaces and punctuation (letter by letter)", () => {
    const x = src("x", { authors: [{ family: "van Dijk", given: "T" }], year: 2000 });
    const y = src("y", { authors: [{ family: "Vance", given: "T" }], year: 2000 });
    const e = src("e", { authors: [{ family: "Émile", given: "T" }], year: 2000 });
    const f = src("f", { authors: [{ family: "Eng", given: "T" }], year: 2000 });
    expect(ids(doc(cite("x", "y", "e", "f")), x, y, e, f)).toEqual(["e", "f", "y", "x"]); // emile < eng (accent ignored); vance < vandijk (space ignored)
  });
  it("a single-author work precedes the same author's multi-author work", () => {
    expect(ids(doc(cite("smithB", "smith")), smith, smithB)).toEqual(["smith", "smithB"]);
  });
  it("same author: earlier year first, n.d. before dated", () => {
    const y1 = src("y1", { authors: [a("J", "Smith")], year: 2022, title: "B" });
    const y0 = src("y0", { authors: [a("J", "Smith")], year: 2018, title: "C" });
    const nd = src("nd", { authors: [a("J", "Smith")], year: undefined, title: "D" });
    expect(ids(doc(cite("y1", "y0", "nd")), y1, y0, nd)).toEqual(["nd", "y0", "y1"]);
  });
  it("different initials: J. before K.", () => {
    const k = src("k", { authors: [a("Kim", "Smith")], year: 2000 });
    const j = src("j", { authors: [a("Jo", "Smith")], year: 2000 });
    expect(ids(doc(cite("k", "j")), k, j)).toEqual(["j", "k"]);
  });
  it("same first author, different co-authors: by the second author", () => {
    const p = src("p", { authors: [a("J", "Smith"), a("B", "Zane")], year: 2000 });
    const q = src("q", { authors: [a("J", "Smith"), a("A", "Young")], year: 2001 });
    expect(ids(doc(cite("p", "q")), p, q)).toEqual(["q", "p"]);
  });
  it("no author: the title stands in, ignoring A, An, The, and sorts among the authors", () => {
    const t1 = src("t1", { authors: [], title: "The Beta guide", year: 2000 });
    const t2 = src("t2", { authors: [], title: "A Zoo handbook", year: 2000 });
    expect(ids(doc(cite("t2", "t1", "smith", "adams")), t1, t2, smith, adams)).toEqual(["adams", "t1", "smith", "t2"]);
  });
  it("same authors and year: ordered by title and labelled a, b", () => {
    const b = src("b", { authors: [a("J", "Smith")], year: 2020, title: "Second paper" });
    const c = src("c", { authors: [a("J", "Smith")], year: 2020, title: "Another paper" });
    const r = buildReferenceList(doc(cite("b", "c")), lookupOf(b, c));
    expect(r.entries.map((e) => e.id)).toEqual(["c", "b"]);
    expect(r.entries.map((e) => e.suffix)).toEqual(["a", "b"]);
    expect(r.entries[0].text).toContain("(2020a)");
    expect(r.entries[1].text).toContain("(2020b)");
    expect(r.entries[0].notes).toHaveLength(1);
  });
  it("undated same-author works are labelled n.d.-a, n.d.-b", () => {
    const b = src("b", { authors: [a("J", "Smith")], year: undefined, title: "B" });
    const c = src("c", { authors: [a("J", "Smith")], year: undefined, title: "A" });
    expect(buildReferenceList(doc(cite("b", "c")), lookupOf(b, c)).entries.map((e) => e.text.slice(0, 22))).toEqual(["Smith, J. (n.d.-a). A.", "Smith, J. (n.d.-b). B."]);
  });
  it("different years by the same author get no letter", () => {
    expect(buildReferenceList(doc(cite("smith", "smithB")), lookupOf(smith, smithB)).entries.every((e) => e.suffix === "")).toBe(true);
  });
  it("is deterministic when everything ties", () => {
    const x = src("x1", { authors: [a("J", "Smith")], year: 2000, title: "Same" });
    const y = src("x2", { authors: [a("J", "Smith")], year: 2000, title: "Same" });
    expect(compareReferences(x, y)).toBeLessThan(0);
    expect(ids(doc(cite("x2", "x1")), x, y)).toEqual(["x1", "x2"]);
  });
});

describe("copy text", () => {
  const list = () => buildReferenceList(doc(cite("smith", "adams")), lookupOf(smith, adams)).entries;
  it("one paragraph per reference, separated by a blank line, with no line breaks inside", () => {
    const t = referencesPlainText(list());
    expect(t).toBe("Adams, A. (2021). Alpha.\n\nSmith, J. (2020). Zeta.");
    expect(t.split("\n\n").every((p) => !p.includes("\n"))).toBe(true);
  });
  it("empty list gives empty text", () => expect(referencesPlainText([])).toBe(""));
  it("html keeps italics, escapes text and sets a hanging indent", () => {
    const book = src("bk", { type: "book", authors: [a("A", "Kim")], year: 2000, title: "A <b> & c", publisher: "P" });
    const h = referencesHtml(buildReferenceList(doc(cite("bk")), lookupOf(book)).entries);
    expect(h).toContain("<i>A &lt;b&gt; &amp; c</i>");
    expect(h).toContain("text-indent:-0.5in");
  });
});
