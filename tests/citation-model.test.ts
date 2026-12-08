import { describe, expect, it } from "vitest";
import {
  addCitationSources,
  newCitation,
  normaliseMode,
  parseCitationIds,
  parseLocators,
  relinkCitationSource,
  removeCitationSource,
  serializeCitationIds,
  serializeLocators,
  setCitationLocator,
  setCitationMode,
} from "../lib/citation-model";

describe("citation attributes", () => {
  it("reads one id (the legacy format) and several, ignoring blanks and repeats", () => {
    expect(parseCitationIds("S1")).toEqual(["S1"]);
    expect(parseCitationIds("S1  src-ab12cd34 S1 ")).toEqual(["S1", "src-ab12cd34"]);
    expect(parseCitationIds("")).toEqual([]);
    expect(parseCitationIds(null)).toEqual([]);
    expect(serializeCitationIds(["a", "b"])).toBe("a b");
  });

  it("round-trips locators and drops anything malformed", () => {
    const ids = ["S1", "S2"];
    const json = serializeLocators({ S1: " 5 ", S2: "", S9: "x" }, ids);
    expect(json).toBe('{"S1":"5"}');
    expect(parseLocators(json)).toEqual({ S1: "5" });
    expect(serializeLocators({}, ids)).toBeNull();
    for (const bad of ["{oops", "[1]", "3", "null", '{"S1":4}']) expect(parseLocators(bad)).toEqual({});
  });

  it("treats anything other than 'narrative' as parenthetical", () => {
    expect(normaliseMode("narrative")).toBe("narrative");
    for (const v of ["parenthetical", "", null, undefined, "x"]) expect(normaliseMode(v)).toBe("parenthetical");
  });
});

describe("editing a citation", () => {
  const base = { ...newCitation(["S1", "S2"]), locators: { S1: "5" } };

  it("adds only sources that are not already cited, and keeps order", () => {
    expect(addCitationSources(base, ["S3", "S1", "S3"]).ids).toEqual(["S1", "S2", "S3"]);
    expect(addCitationSources(base, ["S1"])).toBe(base);
  });

  it("removes one source and its locator, leaving the others", () => {
    const r = removeCitationSource(base, "S1");
    expect(r).toEqual({ ok: true, data: { ...base, ids: ["S2"], locators: {} } });
  });

  it("refuses to remove the last source or one that is not there", () => {
    expect(removeCitationSource(newCitation(["S1"]), "S1")).toEqual({ ok: false, reason: "last-source" });
    expect(removeCitationSource(base, "S9")).toEqual({ ok: false, reason: "not-in-citation" });
  });

  it("sets, changes and clears a locator, and is a no-op when nothing changes", () => {
    const a = setCitationLocator(base, "S2", " 12-14 ");
    expect(a.locators).toEqual({ S1: "5", S2: "12-14" });
    expect(setCitationLocator(a, "S2", "12-14")).toBe(a);
    expect(setCitationLocator(a, "S2", "  ").locators).toEqual({ S1: "5" });
    expect(setCitationLocator(base, "S9", "1")).toBe(base);
  });

  it("switches mode", () => {
    expect(setCitationMode(base, "narrative").mode).toBe("narrative");
    expect(setCitationMode(base, "parenthetical")).toBe(base);
  });
});

describe("relinking", () => {
  const broken = { ...newCitation(["ghost", "S2"]), locators: { ghost: "p. 4" }, label: "Turing 1950" };

  it("replaces the entry in place, keeps its locator and clears the stale cached label", () => {
    const r = relinkCitationSource(broken, "ghost", "S7");
    expect(r).toEqual({ ok: true, data: { ...broken, ids: ["S7", "S2"], locators: { S7: "p. 4" }, label: null } });
  });

  it("refuses to merge into a source the citation already has, and an unknown entry", () => {
    expect(relinkCitationSource(broken, "ghost", "S2")).toEqual({ ok: false, reason: "already-cited" });
    expect(relinkCitationSource(broken, "nope", "S7")).toEqual({ ok: false, reason: "not-in-citation" });
  });

  it("relinking to the same id changes nothing", () => {
    expect(relinkCitationSource(broken, "ghost", "ghost")).toEqual({ ok: true, data: broken });
  });
});

import { needsLeadingSpace, needsTrailingSpace } from "../lib/citation-model";

describe("spacing around an inserted citation", () => {
  it("adds a leading space only when glued to a word, a closing mark or another citation", () => {
    for (const c of ["d", "5", ".", ",", ")", "￼"]) expect(needsLeadingSpace(c), c).toBe(true);
    for (const c of ["", " ", "\n", "(", "[", "“"]) expect(needsLeadingSpace(c), JSON.stringify(c)).toBe(false);
  });
  it("adds a trailing space for narrative citations only, and not before whitespace or punctuation", () => {
    expect(needsTrailingSpace("", "narrative")).toBe(true);
    expect(needsTrailingSpace("a", "narrative")).toBe(true);
    for (const c of [" ", ".", ",", ")", "\n"]) expect(needsTrailingSpace(c, "narrative"), c).toBe(false);
    for (const c of ["", "a", " ", "."]) expect(needsTrailingSpace(c, "parenthetical"), c).toBe(false);
  });
});
