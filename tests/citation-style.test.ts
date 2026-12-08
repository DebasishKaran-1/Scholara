import { describe, expect, it } from "vitest";
import { newCitation, type CitationData } from "../lib/citation-model";
import { APA7, authorText, formatLocator, getStyle, renderCitation, segmentsText, toTitleCase } from "../lib/citation-style";
import { softDeleteSource } from "../lib/sources";
import type { Author, Source } from "../lib/types";
import { src } from "./helpers";

const authors = (...families: string[]): Author[] => families.map((family) => ({ given: "X", family }));
const lib = (...sources: Source[]) => (id: string) => sources.find((s) => s.id === id);
const render = (data: CitationData, ...sources: Source[]) => renderCitation(data, lib(...sources));

const turing = src("T", { authors: authors("Turing"), year: 1950, title: "Computing machinery and intelligence" });
const pair = src("P", { authors: authors("Vaswani", "Shazeer"), year: 2017 });
const trio = src("R", { authors: authors("LeCun", "Bengio", "Hinton"), year: 2015 });
const many = src("M", { authors: authors("Brown", "Mann", "Ryder", "Subbiah", "Kaplan"), year: 2020 });

describe("APA 7 author-year: parenthetical", () => {
  it("one author", () => expect(render(newCitation(["T"]), turing).text).toBe("(Turing, 1950)"));
  it("two authors are joined with an ampersand", () => expect(render(newCitation(["P"]), pair).text).toBe("(Vaswani & Shazeer, 2017)"));
  it("three authors use et al. from the first citation", () => expect(render(newCitation(["R"]), trio).text).toBe("(LeCun et al., 2015)"));
  it("five or more authors also use et al.", () => expect(render(newCitation(["M"]), many).text).toBe("(Brown et al., 2020)"));
  it("uses only the family name, never initials or given names", () => expect(authorText(src("A", { authors: [{ given: "Alan Mathison", family: "Turing" }] }), "parenthetical")).toBe("Turing"));
  it("an organisation (family name only) is used whole", () => {
    const org = src("O", { authors: [{ family: "World Health Organization" }], year: 2021 });
    expect(render(newCitation(["O"]), org).text).toBe("(World Health Organization, 2021)");
  });
});

describe("APA 7 author-year: narrative", () => {
  const n = (id: string, ...s: Source[]) => render(newCitation([id], "narrative"), ...s).text;
  it("one author", () => expect(n("T", turing)).toBe("Turing (1950)"));
  it("two authors are joined with 'and'", () => expect(n("P", pair)).toBe("Vaswani and Shazeer (2017)"));
  it("three or more use et al.", () => expect(n("R", trio)).toBe("LeCun et al. (2015)"));
  it("the year sits in parentheses after the names, locator inside", () => {
    expect(render({ ...newCitation(["T"], "narrative"), locators: { T: "5" } }, turing).text).toBe("Turing (1950, p. 5)");
  });
});

describe("missing year and missing authors", () => {
  it("no year gives n.d.", () => {
    const s = src("N", { authors: authors("Smith"), year: undefined });
    expect(render(newCitation(["N"]), s).text).toBe("(Smith, n.d.)");
    expect(render(newCitation(["N"], "narrative"), s).text).toBe("Smith (n.d.)");
  });
  it("no author: an article title is quoted, in title case, with the comma inside the quotes", () => {
    const s = src("A", { authors: [], year: 2019, title: "the rise of attention models" });
    expect(render(newCitation(["A"]), s).text).toBe("(“The Rise of Attention Models,” 2019)");
    expect(render(newCitation(["A"], "narrative"), s).text).toBe("“The Rise of Attention Models” (2019)");
  });
  it("no author: a book title is italic and has no quotation marks", () => {
    const s = src("B", { authors: [], type: "book", year: 2001, title: "a field guide to birds" });
    const r = render(newCitation(["B"]), s);
    expect(r.text).toBe("(A Field Guide to Birds, 2001)");
    expect(r.segments.find((x) => x.italic)?.text).toBe("A Field Guide to Birds");
  });
  it("no author and no year", () => {
    const s = src("C", { authors: [], type: "report", year: undefined, title: "Annual review" });
    expect(render(newCitation(["C"]), s).text).toBe("(Annual Review, n.d.)");
  });
  it("a long title is shortened to its first words", () => {
    const s = src("L", { authors: [], type: "book", year: 2010, title: "Understanding the long history of small things in large systems" });
    expect(render(newCitation(["L"]), s).text).toBe("(Understanding the Long History, 2010)");
  });
});

describe("title case", () => {
  it.each([
    ["the rise of attention models", "The Rise of Attention Models"],
    ["a study of mice and men", "A Study of Mice and Men"],
    ["BERT: pre-training of deep models", "BERT: Pre-training of Deep Models"],
    ["learning to rank", "Learning to Rank"],
    ["what is it for", "What Is It For"],
  ])("%s", (input, out) => expect(toTitleCase(input)).toBe(out));
});

describe("several sources in one citation", () => {
  it("are ordered alphabetically by author and separated by semicolons", () => {
    expect(render(newCitation(["T", "R"]), turing, trio).text).toBe("(LeCun et al., 2015; Turing, 1950)");
  });
  it("narrative lists them with 'and' (two) or a serial comma (three)", () => {
    expect(render(newCitation(["T", "R"], "narrative"), turing, trio).text).toBe("LeCun et al. (2015) and Turing (1950)");
    expect(render(newCitation(["T", "R", "P"], "narrative"), turing, trio, pair).text).toBe("LeCun et al. (2015), Turing (1950), and Vaswani and Shazeer (2017)");
  });
  it("works by the same authors share one name, oldest year first, n.d. before dated", () => {
    const a = src("A1", { authors: authors("Smith"), year: 2020 });
    const b = src("A2", { authors: authors("Smith"), year: 2018 });
    const c = src("A3", { authors: authors("Smith"), year: undefined });
    expect(render(newCitation(["A1", "A2", "A3"]), a, b, c).text).toBe("(Smith, n.d., 2018, 2020)");
    expect(render(newCitation(["A1", "A2"], "narrative"), a, b).text).toBe("Smith (2018, 2020)");
  });
  it("the stored order of the items does not change the rendered order", () => {
    expect(render(newCitation(["R", "T"]), turing, trio).text).toBe(render(newCitation(["T", "R"]), turing, trio).text);
  });
});

describe("locators", () => {
  it.each([
    ["5", "p. 5"],
    ["12-14", "pp. 12–14"],
    ["12 – 14", "pp. 12–14"],
    ["Chapter 3", "Chapter 3"],
    ["para. 4", "para. 4"],
    ["p. 5", "p. 5"],
    ["  ", null],
    [undefined, null],
  ])("%s", (raw, out) => expect(formatLocator(raw)).toBe(out));

  it("parenthetical: the locator follows the year", () => {
    expect(render({ ...newCitation(["T"]), locators: { T: "12-14" } }, turing).text).toBe("(Turing, 1950, pp. 12–14)");
  });
  it("each source keeps its own locator, and a located work is not merged with its siblings", () => {
    const a = src("A1", { authors: authors("Smith"), year: 2018 });
    const b = src("A2", { authors: authors("Smith"), year: 2020 });
    expect(render({ ...newCitation(["A1", "A2"]), locators: { A2: "7" } }, a, b).text).toBe("(Smith, 2018; Smith, 2020, p. 7)");
  });
  it("a quoted title keeps its comma inside the quotation marks, then the year and locator", () => {
    const s = src("A", { authors: [], year: 2019, title: "Short piece" });
    expect(render({ ...newCitation(["A"]), locators: { A: "3" } }, s).text).toBe("(“Short Piece,” 2019, p. 3)");
  });
});

describe("live updates: the source record is the only source of truth", () => {
  it("changing the year changes the citation, with the same citation data", () => {
    const data = newCitation(["T"]);
    expect(render(data, turing).text).toBe("(Turing, 1950)");
    expect(render(data, { ...turing, year: 1952 }).text).toBe("(Turing, 1952)");
    expect(render(data, { ...turing, authors: authors("Turing", "Church") }).text).toBe("(Turing & Church, 1950)");
  });
  it("a stale cached label never overrides a resolvable source", () => {
    expect(render({ ...newCitation(["T"]), label: "Somebody Else 1999" }, turing).text).toBe("(Turing, 1950)");
  });
});

describe("missing and deleted sources", () => {
  it("an unknown id is shown as missing and never replaced by another source", () => {
    const r = render(newCitation(["ghost"]), turing);
    expect(r.text).toBe("(missing source)");
    expect(r.state).toBe("missing");
  });
  it("a legacy cached label is shown for one unresolved source", () => {
    const r = render({ ...newCitation(["ghost"]), label: "Turing 1950" }, turing);
    expect(r.text).toBe("(Turing 1950)");
    expect(r.state).toBe("missing");
  });
  it("a deleted source still renders its author and year, flagged as deleted", () => {
    const gone = softDeleteSource([turing], "T", 5)[0];
    const r = render(newCitation(["T"]), gone);
    expect(r.text).toBe("(Turing, 1950)");
    expect(r.state).toBe("deleted");
  });
  it("one missing entry among valid ones: the valid ones still render and the state is missing", () => {
    const r = render(newCitation(["T", "ghost"]), turing);
    expect(r.text).toBe("(Turing, 1950; missing source)");
    expect(r.state).toBe("missing");
  });
  it("a citation with no ids at all is missing", () => {
    expect(render(newCitation([]), turing).state).toBe("missing");
  });
});

describe("style selection", () => {
  it("APA 7 is the default and unknown ids fall back to it", () => {
    expect(getStyle("apa7")).toBe(APA7);
    expect(getStyle("mla9")).toBe(APA7);
  });
  it("renders through any style that implements the interface", () => {
    const shout = { id: "x", name: "x", formatInText: () => [{ text: "CUSTOM" }] };
    expect(segmentsText(renderCitation(newCitation(["T"]), lib(turing), shout).segments)).toBe("CUSTOM");
  });
});
