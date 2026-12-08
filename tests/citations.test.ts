import { describe, expect, it } from "vitest";
import { citationUsage, citedSourceIds, countCitations, extractCitations, migrateCitationHtml, migrateCitations, resolveCitation } from "../lib/citations";
import { INITIAL_PROJECT, INITIAL_SOURCES } from "../lib/mock-data";
import { softDeleteSource } from "../lib/sources";
import { cite, project, src } from "./helpers";

describe("extracting citations", () => {
  it("reads ids in document order, repeats included", () => {
    const html = `<p>A ${cite("S2")} b ${cite("S1")} c ${cite("S2")}</p><p>${cite("src-3f9a1c2e", "Lovelace 2020")}</p>`;
    expect(extractCitations(html)).toEqual(["S2", "S1", "S2", "src-3f9a1c2e"]);
    expect(citedSourceIds(html)).toEqual(["S2", "S1", "src-3f9a1c2e"]);
    expect(countCitations(html)).toBe(4);
    expect(countCitations(html, "S2")).toBe(2);
    expect(countCitations(html, "S9")).toBe(0);
  });

  it("reads the id, not the displayed label", () => {
    expect(extractCitations(cite("S1", "Totally different text (Nobody, 1900)"))).toEqual(["S1"]);
  });

  it("copes with attribute order, quote style and entities", () => {
    expect(extractCitations(`<span role="button" data-citation="S1">[S1]</span>`)).toEqual(["S1"]);
    expect(extractCitations(`<span data-citation='S2'>x</span>`)).toEqual(["S2"]);
    expect(extractCitations(`<span data-citation="a&amp;b">x</span>`)).toEqual(["a&b"]);
    expect(extractCitations(`<span data-citation="a&quot;b">x</span>`)).toEqual(['a"b']);
  });

  it("ignores empty ids, other elements and escaped text that merely looks like a citation", () => {
    expect(extractCitations(`<span data-citation="">x</span><span data-citation="  ">y</span>`)).toEqual([]);
    expect(extractCitations(`<a data-citation="S1">x</a><div data-citation="S2">y</div>`)).toEqual([]);
    expect(extractCitations(`<p>&lt;span data-citation="S9"&gt; is how a citation is stored</p>`)).toEqual([]);
    expect(extractCitations("")).toEqual([]);
    expect(extractCitations("<p>No citations here</p>")).toEqual([]);
  });

  it("handles citations inside lists, quotes and headings", () => {
    const html = `<ul><li><p>x ${cite("S1")}</p></li></ul><blockquote><p>${cite("S2")}</p></blockquote><h2>t ${cite("S3")}</h2>`;
    expect(citedSourceIds(html)).toEqual(["S1", "S2", "S3"]);
  });

  it("finds the citations that already exist in the seed documents", () => {
    const lit = INITIAL_PROJECT.documents.find((d) => d.id === "literature-review")!;
    expect(citedSourceIds(lit.content)).toEqual(["S1", "S2", "S3"]);
    expect(countCitations(lit.content)).toBe(6);
    for (const id of citedSourceIds(lit.content)) expect(INITIAL_SOURCES.some((s) => s.id === id)).toBe(true);
  });
});

describe("citation usage", () => {
  it("counts citations and distinct documents", () => {
    const docs = [
      { id: "d1", content: `${cite("S1")}${cite("S1")}` },
      { id: "d2", content: cite("S1") },
      { id: "d3", content: cite("S2") },
    ];
    expect(citationUsage(docs, "S1")).toEqual({ citations: 3, documents: 2 });
    expect(citationUsage(docs, "S9")).toEqual({ citations: 0, documents: 0 });
  });
});

describe("resolving a citation to its source", () => {
  const lib = [src("S1"), src("S2")];

  it("resolves an active source", () => {
    expect(resolveCitation(lib, "S2")).toEqual({ status: "ok", source: lib[1] });
  });

  it("reports a soft-deleted source as deleted, still carrying its record for recovery", () => {
    const r = resolveCitation(softDeleteSource(lib, "S1", 5), "S1");
    expect(r.status).toBe("deleted");
    if (r.status === "deleted") expect(r.source.id).toBe("S1");
  });

  it("reports an id with no record as unknown and never substitutes another source", () => {
    expect(resolveCitation(lib, "S3")).toEqual({ status: "unknown" });
    expect(resolveCitation([], "S1")).toEqual({ status: "unknown" });
  });

  it("recovers after restore", () => {
    const deleted = softDeleteSource(lib, "S1", 5);
    expect(resolveCitation(deleted, "S1").status).toBe("deleted");
    expect(resolveCitation(lib, "S1").status).toBe("ok");
  });
});

describe("multi-source citations", () => {
  const multi = (ids: string, label = "") => `<span data-citation="${ids}" data-mode="narrative">x${label}</span>`;

  it("yields one id per cited source, so each is attached and counted", () => {
    const html = `<p>${multi("S1 S2")} and ${cite("S2")}</p>`;
    expect(extractCitations(html)).toEqual(["S1", "S2", "S2"]);
    expect(citedSourceIds(html)).toEqual(["S1", "S2"]);
    expect(countCitations(html, "S2")).toBe(2);
    expect(countCitations(html)).toBe(3);
  });
});

describe("migrating cached labels (legacy citations)", () => {
  const withLabel = (id: string, label: string) => `<span data-citation="${id}" data-label="${label}" role="button">[${label}]</span>`;
  const known = new Set(["S1", "S2"]);

  it("drops the cached label where the id resolves, keeping the id and everything else", () => {
    const html = `<p>See ${withLabel("S1", "Turing 1950")} and ${cite("S2")}.</p>`;
    const out = migrateCitationHtml(html, known);
    expect(out).not.toContain("data-label");
    expect(extractCitations(out)).toEqual(["S1", "S2"]);
    expect(out).toContain("See ");
  });

  it("keeps the label on a citation whose id does not resolve, so nothing is silently lost", () => {
    const html = withLabel("ghost", "Turing 1950");
    expect(migrateCitationHtml(html, known)).toBe(html);
  });

  it("keeps the label while any id of a multi-source citation is unresolved", () => {
    const html = `<span data-citation="S1 ghost" data-label="x">[x]</span>`;
    expect(migrateCitationHtml(html, known)).toBe(html);
  });

  it("never lets a label decide the source: the id wins even when the label names someone else", () => {
    const out = migrateCitationHtml(withLabel("S1", "Nobody 1900"), known);
    expect(extractCitations(out)).toEqual(["S1"]);
  });

  it("is repeatable: a second run changes nothing and returns the same string", () => {
    const once = migrateCitationHtml(`<p>${withLabel("S1", "A 1")}</p>`, known);
    expect(migrateCitationHtml(once, known)).toBe(once);
  });

  it("does not touch prose that merely mentions the attribute", () => {
    const html = `<p>the data-label attribute and data-citation="S1"</p>`;
    expect(migrateCitationHtml(html, known)).toBe(html);
  });

  it("migrates every document, reports unresolved ids and returns the same projects when idle", () => {
    const projects = [project("p", { d1: withLabel("S1", "A 1"), d2: withLabel("ghost", "B 2") })];
    const r = migrateCitations(projects, [src("S1")]);
    expect(r.rewritten).toBe(1);
    expect(r.unresolved).toEqual(["ghost"]);
    expect(r.projects[0].documents[0].content).not.toContain("data-label");
    expect(r.projects[0].documents[1].content).toContain("data-label");
    expect(migrateCitations(r.projects, [src("S1")]).projects).toBe(r.projects);
  });
});
