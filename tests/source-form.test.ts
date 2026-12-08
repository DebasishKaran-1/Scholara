import { describe, expect, it } from "vitest";
import { emptyForm, fieldsFor, formFromSource, isDirty, moveAuthor, toInput, visibleFields } from "../lib/source-form";
import { matchesQuery } from "../lib/source-search";
import { createSource, updateSource } from "../lib/sources";
import type { Source } from "../lib/types";
import { src, T0 } from "./helpers";

const full: Source = src("S1", {
  type: "journal-article", title: "Deep Learning", authors: [{ given: "Yann", family: "LeCun" }, { family: "OpenAI" }],
  containerTitle: "Nature", year: 2015, doi: "10.1038/nature14539", url: "https://example.org/x", abstract: "Abs.",
  volume: "521", issue: "7553", pages: "436-444", pageCount: 9, publisher: "Springer",
});

describe("form <-> source conversion", () => {
  it("starts with one empty author row and no values", () => {
    const f = emptyForm();
    expect(f.authors).toEqual([{ given: "", family: "" }]);
    expect(f.title).toBe("");
  });

  it("round-trips every field of a source through the form unchanged", () => {
    const r = updateSource([full], "S1", toInput(formFromSource(full)), T0 + 1);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(r.sources).toEqual([full]);
    expect(r.source.updatedAt).toBe(T0);
  });

  it("an edit through the form never drops pageCount or other fields it did not touch", () => {
    const f = formFromSource(full);
    f.title = "Deep Learning (revised)";
    const r = updateSource([full], "S1", toInput(f), T0 + 9);
    if (!r.ok) throw new Error("update failed");
    expect(r.source).toMatchObject({ pageCount: 9, volume: "521", issue: "7553", publisher: "Springer", doi: "10.1038/nature14539", title: "Deep Learning (revised)" });
  });

  it("keeps the author order and an organisation's family-only name", () => {
    const f = formFromSource(full);
    expect(f.authors).toEqual([{ given: "Yann", family: "LeCun" }, { given: "", family: "OpenAI" }]);
    expect(toInput(f).authors).toEqual([{ given: "Yann", family: "LeCun" }, { family: "OpenAI" }]);
  });

  it("an untouched form with only a title creates a valid title-only source", () => {
    const f = { ...emptyForm(), title: "Only a title" };
    const r = createSource([], toInput(f), T0);
    expect(r.ok).toBe(true);
  });

  it("blank number boxes mean no value; text that is not a number is reported", () => {
    expect(toInput({ ...emptyForm(), title: "T", year: "  ", pageCount: "" })).toMatchObject({ year: null, pageCount: null });
    const bad = createSource([], toInput({ ...emptyForm(), title: "T", year: "abc" }), T0);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.year).toBeTruthy();
  });

  it("surfaces validation errors from the data layer for every bad field at once", () => {
    const f = { ...emptyForm(), title: " ", year: "1", doi: "x", url: "nope", pageCount: "0" };
    const r = createSource([], toInput(f), T0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["doi", "pageCount", "title", "url", "year"]);
  });

  it("an author with a given name but no family name is an error, not silently dropped", () => {
    const f = { ...emptyForm(), title: "T", authors: [{ given: "Solo", family: "" }] };
    const r = createSource([], toInput(f), T0);
    expect(r.ok).toBe(false);
  });
});

describe("type-specific fields", () => {
  it("shows journal fields for a journal article and not a publisher", () => {
    const keys = visibleFields({ ...emptyForm(), type: "journal-article" }).map(([k]) => k);
    expect(keys).toEqual(["containerTitle", "volume", "issue", "pages", "doi", "url"]);
  });

  it("shows only what a book needs", () => {
    expect(visibleFields({ ...emptyForm(), type: "book" }).map(([k]) => k)).toEqual(["publisher", "doi", "url"]);
  });

  it("labels the same field appropriately per type", () => {
    expect(fieldsFor("journal-article").containerTitle).toBe("Journal");
    expect(fieldsFor("conference-paper").containerTitle).toBe("Conference or proceedings");
    expect(fieldsFor("website").containerTitle).toBe("Website name");
    expect(fieldsFor("thesis").publisher).toBe("Institution");
  });

  it("switching type never hides a field that already holds a value", () => {
    const f = { ...formFromSource(full), type: "book" as const };
    const keys = visibleFields(f).map(([k]) => k);
    expect(keys).toEqual(expect.arrayContaining(["containerTitle", "volume", "issue", "pages", "publisher", "doi", "url"]));
    const r = updateSource([full], "S1", toInput(f), T0 + 1);
    if (!r.ok) throw new Error("update failed");
    expect(r.source).toMatchObject({ type: "book", containerTitle: "Nature", volume: "521", pages: "436-444" });
  });

  it("every type exposes at least a URL or a DOI so any source can be located", () => {
    for (const t of ["journal-article", "conference-paper", "book", "book-chapter", "thesis", "report", "website", "preprint", "other"] as const) {
      const f = fieldsFor(t);
      expect(Boolean(f.url || f.doi)).toBe(true);
    }
  });
});

describe("reordering authors", () => {
  const list = ["a", "b", "c"];
  it("moves one author without disturbing the rest", () => {
    expect(moveAuthor(list, 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveAuthor(list, 1, 1)).toEqual(["a", "c", "b"]);
  });
  it("does nothing past either end, returning the same array", () => {
    expect(moveAuthor(list, 0, -1)).toBe(list);
    expect(moveAuthor(list, 2, 1)).toBe(list);
    expect(moveAuthor(list, 5, 1)).toBe(list);
  });
  it("does not mutate its input", () => {
    moveAuthor(list, 0, 1);
    expect(list).toEqual(["a", "b", "c"]);
  });
  it("persists the new order through create", () => {
    const f = { ...emptyForm(), title: "T", authors: moveAuthor([{ given: "A", family: "One" }, { given: "B", family: "Two" }], 1, -1) };
    const r = createSource([], toInput(f), T0);
    if (!r.ok) throw new Error("create failed");
    expect(r.source.authors.map((a) => a.family)).toEqual(["Two", "One"]);
  });
});

describe("dirty tracking", () => {
  it("detects changes and ignores identical forms", () => {
    const a = formFromSource(full);
    expect(isDirty(a, formFromSource(full))).toBe(false);
    expect(isDirty({ ...a, title: "x" }, a)).toBe(true);
  });
});

describe("library search", () => {
  const s = src("S1", { title: "Attention Is All You Need", authors: [{ given: "Ashish", family: "Vaswani" }], year: 2017, doi: "10.5555/3295222", containerTitle: "NeurIPS" });
  it.each([["attention"], ["VASWANI"], ["2017"], ["need attention"], ["10.5555/3295222"], ["neurips vaswani"], ["Ashish Vaswani"], ["   "]])("matches %j", (q) => {
    expect(matchesQuery(s, q)).toBe(true);
  });
  it.each([["transformer"], ["2018"], ["vaswani 2018"]])("does not match %j", (q) => {
    expect(matchesQuery(s, q)).toBe(false);
  });
  it("ignores accents and punctuation", () => {
    expect(matchesQuery(src("x", { title: "Réseaux de neurones" }), "reseaux neurones")).toBe(true);
  });
});
