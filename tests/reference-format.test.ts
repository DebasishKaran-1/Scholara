import { describe, expect, it } from "vitest";
import { formatPages, formatReference, initials, referenceAuthors, referenceLink } from "../lib/reference-format";
import { src } from "./helpers";

const a = (given: string | undefined, family: string) => ({ given, family });
const fmt = (s: ReturnType<typeof src>, label?: string) => formatReference(s, label);

describe("initials and authors", () => {
  it("initials", () => {
    expect(initials("Yann")).toBe("Y.");
    expect(initials("John Ronald Reuel")).toBe("J. R. R.");
    expect(initials("Jean-Paul")).toBe("J.-P.");
    expect(initials("J.")).toBe("J.");
    expect(initials("élodie")).toBe("É.");
    expect(initials(undefined)).toBe("");
  });
  it("one, two, three authors", () => {
    expect(referenceAuthors([a("Alan", "Turing")])).toBe("Turing, A.");
    expect(referenceAuthors([a("Ashish", "Vaswani"), a("Noam", "Shazeer")])).toBe("Vaswani, A., & Shazeer, N.");
    expect(referenceAuthors([a("Yann", "LeCun"), a("Yoshua", "Bengio"), a("Geoffrey", "Hinton")])).toBe("LeCun, Y., Bengio, Y., & Hinton, G.");
  });
  it("organisation and family-name-only authors have no initials", () => {
    expect(referenceAuthors([{ family: "World Health Organization" }])).toBe("World Health Organization");
  });
  it("twenty authors are all listed; twenty-one use the ellipsis form", () => {
    const n = (k: number) => Array.from({ length: k }, (_, x) => a("A", `F${String(x + 1).padStart(2, "0")}`));
    expect(referenceAuthors(n(20))).toContain(", & F20, A.");
    const text = referenceAuthors(n(21))!;
    expect(text).toContain("F19, A., . . . F21, A.");
    expect(text).not.toContain("F20");
  });
  it("no authors is null", () => expect(referenceAuthors([])).toBeNull());
});

describe("pages, DOI and URL", () => {
  it("pages use an en dash", () => {
    expect(formatPages("436-444")).toEqual({ text: "436–444", range: true });
    expect(formatPages("12 — 14")).toEqual({ text: "12–14", range: true });
    expect(formatPages("e12345")).toEqual({ text: "e12345", range: false });
    expect(formatPages(" ")).toBeNull();
  });
  it("a DOI becomes a resolver URL and wins over a URL", () => {
    expect(referenceLink({ doi: "10.1000/xyz", url: "https://x.org" })).toBe("https://doi.org/10.1000/xyz");
    expect(referenceLink({ url: "https://x.org/a" })).toBe("https://x.org/a");
    expect(referenceLink({})).toBeNull();
  });
});

describe("APA 7 reference formats", () => {
  it("journal article", () => {
    const s = src("1", { type: "journal-article", authors: [a("Yann", "LeCun"), a("Yoshua", "Bengio"), a("Geoffrey", "Hinton")], year: 2015, title: "Deep learning", containerTitle: "Nature", volume: "521", issue: "7553", pages: "436-444", doi: "10.1038/nature14539" });
    const r = fmt(s);
    expect(r.text).toBe("LeCun, Y., Bengio, Y., & Hinton, G. (2015). Deep learning. Nature, 521(7553), 436–444. https://doi.org/10.1038/nature14539");
    expect(r.segments.filter((x) => x.italic).map((x) => x.text)).toEqual(["Nature", "521"]);
    expect(r.missing).toEqual([]);
  });
  it("journal article without issue, pages or DOI is still valid and says what is missing", () => {
    const r = fmt(src("1", { type: "journal-article", authors: [a("A", "Smith")], year: 2020, title: "A study", containerTitle: "Journal of Things" }));
    expect(r.text).toBe("Smith, A. (2020). A study. Journal of Things.");
    expect(r.missing).toEqual(["volume", "pages", "DOI or URL"]);
  });
  it("journal article with a URL only", () => {
    const r = fmt(src("1", { type: "journal-article", authors: [a("A", "Smith")], year: 2020, title: "A study", containerTitle: "J", volume: "3", pages: "1-2", url: "https://example.org/p" }));
    expect(r.text).toBe("Smith, A. (2020). A study. J, 3, 1–2. https://example.org/p");
  });
  it("conference paper", () => {
    const r = fmt(src("1", { type: "conference-paper", authors: [a("Ashish", "Vaswani")], year: 2017, title: "Attention is all you need", containerTitle: "Advances in Neural Information Processing Systems", pages: "5998-6008", publisher: "Curran Associates" }));
    expect(r.text).toBe("Vaswani, A. (2017). Attention is all you need. In Advances in Neural Information Processing Systems (pp. 5998–6008). Curran Associates.");
    expect(r.segments.find((x) => x.italic)?.text).toBe("Advances in Neural Information Processing Systems");
  });
  it("book", () => {
    const r = fmt(src("1", { type: "book", authors: [a("Thomas", "Kuhn")], year: 1962, title: "The structure of scientific revolutions", publisher: "University of Chicago Press" }));
    expect(r.text).toBe("Kuhn, T. (1962). The structure of scientific revolutions. University of Chicago Press.");
    expect(r.segments[1]).toEqual({ text: "The structure of scientific revolutions", italic: true });
  });
  it("book chapter with a single page", () => {
    const r = fmt(src("1", { type: "book-chapter", authors: [a("A", "Writer")], year: 2019, title: "On chapters", containerTitle: "The big book", pages: "7", publisher: "Press" }));
    expect(r.text).toBe("Writer, A. (2019). On chapters. In The big book (p. 7). Press.");
  });
  it("website drops a site name that repeats the author", () => {
    const own = fmt(src("1", { type: "website", authors: [{ family: "World Health Organization" }], year: 2021, title: "Mental health", containerTitle: "World Health Organization", url: "https://who.int/m" }));
    expect(own.text).toBe("World Health Organization. (2021). Mental health. https://who.int/m");
    const other = fmt(src("2", { type: "website", authors: [a("Sam", "Lee")], year: 2022, title: "A page", containerTitle: "Example Blog", url: "https://e.com/p" }));
    expect(other.text).toBe("Lee, S. (2022). A page. Example Blog. https://e.com/p");
    expect(other.missing).toEqual([]);
  });
  it("thesis, report, preprint and other", () => {
    expect(fmt(src("1", { type: "thesis", authors: [a("Ada", "Lovelace")], year: 1843, title: "Notes", publisher: "University of London" })).text).toBe("Lovelace, A. (1843). Notes [Thesis, University of London].");
    expect(fmt(src("2", { type: "report", authors: [{ family: "OECD" }], year: 2020, title: "Outlook", publisher: "OECD Publishing" })).text).toBe("OECD. (2020). Outlook. OECD Publishing.");
    expect(fmt(src("3", { type: "preprint", authors: [a("A", "Kim")], year: 2023, title: "A preprint", containerTitle: "arXiv", doi: "10.48550/arxiv.2301.00001" })).text).toBe("Kim, A. (2023). A preprint. arXiv. https://doi.org/10.48550/arxiv.2301.00001");
    expect(fmt(src("4", { type: "other", authors: [a("A", "Kim")], year: 2023, title: "Something" })).text).toBe("Kim, A. (2023). Something.");
  });
  it("a title that ends in a question mark gets no extra period", () => {
    expect(fmt(src("1", { type: "book", authors: [a("A", "Kim")], year: 2000, title: "Why?", publisher: "P" })).text).toBe("Kim, A. (2000). Why? P.");
  });
});

describe("missing metadata", () => {
  it("no author: the title moves to the author position", () => {
    const r = fmt(src("1", { type: "journal-article", authors: [], year: 2020, title: "An untitled study", containerTitle: "J", volume: "1", pages: "2-3" }));
    expect(r.text).toBe("An untitled study. (2020). J, 1, 2–3.");
    expect(r.missing).toContain("author");
  });
  it("no author, italic type", () => {
    const r = fmt(src("1", { type: "book", authors: [], year: 2020, title: "Guide", publisher: "P" }));
    expect(r.text).toBe("Guide. (2020). P.");
    expect(r.segments[0]).toEqual({ text: "Guide", italic: true });
  });
  it("no year is n.d., and is reported", () => {
    const r = fmt(src("1", { type: "book", authors: [a("A", "Kim")], year: undefined, title: "T", publisher: "P" }));
    expect(r.text).toBe("Kim, A. (n.d.). T. P.");
    expect(r.missing).toContain("year");
  });
  it("never invents fields: a bare record has only author, year and title", () => {
    const r = fmt(src("1", { type: "other", authors: [a("A", "Kim")], year: 2001, title: "Bare" }));
    expect(r.text).toBe("Kim, A. (2001). Bare.");
  });
  it("a year label replaces the year", () => {
    expect(fmt(src("1", { type: "other", authors: [a("A", "Kim")], year: 2001, title: "Bare" }), "2001a").text).toBe("Kim, A. (2001a). Bare.");
  });
});
