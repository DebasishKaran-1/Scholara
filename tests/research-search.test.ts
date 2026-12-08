import { describe, expect, it } from "vitest";
import { createScanSearcher, MAX_HITS, MAX_HITS_PER_FILE, type SearchRequest } from "../lib/pdf-global-search";
import { foldText, MAX_MATCHES, searchPages, searchPagesWindow } from "../lib/pdf-search";
import { evidenceSnippet, searchMemory, sourceFields, type ResearchScope } from "../lib/research-search";
import { foldMapped, markWords, phraseSnippet } from "../lib/research-search/text";
import { queryEvidence, updateEvidence } from "../lib/evidence";
import { src, T0 } from "./helpers";
import type { Evidence, ExtractionStatus, PdfFile, Source } from "../lib/types";

const instant = { yieldToUi: async () => {} };
const file = (id: string, sourceId: string, over: { status?: ExtractionStatus; updatedAt?: number; filename?: string } = {}): PdfFile => ({
  id, sourceId, filename: over.filename ?? `${id}.pdf`, size: 1, hash: id, pageCount: 1, importedAt: 1, extraction: { status: over.status ?? "done", updatedAt: over.updatedAt ?? 1 },
});
const words = (n: number, w = "word") => Array.from({ length: n }, () => w).join(" ");

/* ---------- PDF text ---------- */

describe("searchPagesWindow", () => {
  const pages = ["Sleep and sleep.", "No match.", "SLEEP — sleep, sléep"];
  it("numbers matches exactly as the reader's searchPages does", () => {
    const all = searchPages(pages, "sleep").matches;
    const w = searchPagesWindow(pages, "sleep", 100);
    expect(w.matches).toEqual(all);
    expect(w.total).toBe(all.length);
  });
  it("counts every match but builds snippets only for the window", () => {
    const w = searchPagesWindow(pages, "sleep", 2);
    expect(w.total).toBe(5);
    expect(w.matches.map((m) => [m.page, m.index])).toEqual([[1, 0], [1, 1]]);
  });
  it("gives exact totals past the reader's own MAX_MATCHES", () => {
    const big = [words(MAX_MATCHES + 250)];
    expect(searchPages(big, "word").truncated).toBe(true);
    expect(searchPagesWindow(big, "word", 20).total).toBe(MAX_MATCHES + 250);
  });
});

describe("library PDF scan: exact totals, per-file paging and resuming past the overall limit", () => {
  const sources = [{ id: "S1", title: "One" }, { id: "S2", title: "Two" }];
  const req = (over: Partial<SearchRequest>): SearchRequest => ({ query: "word", files: [], sources, includeDeleted: false, ...over });

  it("reports the exact total of a file even when only the first matches are shown", async () => {
    const s = createScanSearcher(async () => [words(700)], instant);
    const r = (await s.search(req({ files: [file("a", "S1")] })))!;
    expect(r.results[0].total).toBe(700);
    expect(r.results[0].totalIsLowerBound).toBe(false);
    expect(r.results[0].hits).toHaveLength(MAX_HITS_PER_FILE);
  });

  it("shows more of one file on request, continuing the same numbering", async () => {
    const s = createScanSearcher(async () => [words(50)], instant);
    const first = (await s.search(req({ files: [file("a", "S1")] })))!;
    const more = (await s.search(req({ files: [file("a", "S1")], perFile: { a: 40 } })))!;
    expect(more.results[0].hits).toHaveLength(40);
    expect(more.results[0].hits.slice(0, 20)).toEqual(first.results[0].hits);
    expect(more.results[0].hits.map((h) => h.index)).toEqual(Array.from({ length: 40 }, (_, i) => i));
  });

  it("stops at the overall limit, says how many PDFs were not searched, and continues when the budget grows", async () => {
    const files = Array.from({ length: 15 }, (_, i) => file(`f${String(i).padStart(2, "0")}`, "S1"));
    const reads: string[] = [];
    const s = createScanSearcher(async (id) => { reads.push(id); return [words(20)]; }, instant);
    const first = (await s.search(req({ files })))!;
    expect(first.hitCount).toBe(MAX_HITS);
    expect(first.truncated).toBe(true);
    expect(first.unsearched).toBe(5);
    expect(reads).toHaveLength(10);

    const next = (await s.search(req({ files, maxHits: MAX_HITS * 2 })))!;
    expect(next.truncated).toBe(false);
    expect(next.unsearched).toBe(0);
    expect(next.results).toHaveLength(15);
    // The earlier results are unchanged and come first; only the 5 new files were read.
    expect(next.results.slice(0, 10)).toEqual(first.results);
    expect(reads).toHaveLength(15);
  });

  it("is not truncated when everything fits", async () => {
    const s = createScanSearcher(async () => [words(3)], instant);
    const r = (await s.search(req({ files: [file("a", "S1"), file("b", "S2")] })))!;
    expect(r.truncated).toBe(false);
    expect(r.unsearched).toBe(0);
  });
});

describe("live updates of the PDF scan: only changed files are read again", () => {
  const sources = [{ id: "S1", title: "One" }, { id: "S2", title: "Two" }];
  const text: Record<string, string[]> = { a: ["sleep here"], b: ["sleep there"] };
  const setup = () => {
    const reads: string[] = [];
    const s = createScanSearcher(async (id) => { reads.push(id); return text[id]; }, instant);
    return { s, reads };
  };
  const req = (files: PdfFile[], over: Partial<SearchRequest> = {}): SearchRequest => ({ query: "sleep", files, sources, includeDeleted: false, ...over });

  it("a repeat search reads nothing", async () => {
    const { s, reads } = setup();
    const files = [file("a", "S1"), file("b", "S2")];
    const one = await s.search(req(files));
    const two = await s.search(req(files));
    expect(reads).toEqual(["a", "b"]);
    expect(two).toEqual(one);
  });
  it("a file whose text changed (new extraction) is read again, and only that one", async () => {
    const { s, reads } = setup();
    await s.search(req([file("a", "S1"), file("b", "S2")]));
    text.b = ["sleep, sleep and sleep"];
    const r = (await s.search(req([file("a", "S1"), file("b", "S2", { updatedAt: 2 })])))!;
    expect(reads).toEqual(["a", "b", "b"]);
    expect(r.results.find((x) => x.fileId === "b")!.total).toBe(3);
    text.b = ["sleep there"];
  });
  it("a file that finishes extracting is searched; a removed file disappears", async () => {
    const { s } = setup();
    const pending = (await s.search(req([file("a", "S1"), file("b", "S2", { status: "extracting" })])))!;
    expect(pending.skipped.map((x) => x.fileId)).toEqual(["b"]);
    const done = (await s.search(req([file("a", "S1"), file("b", "S2", { updatedAt: 3 })])))!;
    expect(done.results.map((x) => x.fileId)).toEqual(["a", "b"]);
    const removed = (await s.search(req([file("a", "S1")])))!;
    expect(removed.results.map((x) => x.fileId)).toEqual(["a"]);
  });
  it("a renamed source is reflected without reading any file", async () => {
    const { s, reads } = setup();
    await s.search(req([file("a", "S1")]));
    const r = (await s.search(req([file("a", "S1")], { sources: [{ id: "S1", title: "Renamed" }] })))!;
    expect(r.results[0].sourceTitle).toBe("Renamed");
    expect(reads).toEqual(["a"]);
  });
  it("a deleted source drops its PDFs from the default scope without reading", async () => {
    const { s, reads } = setup();
    await s.search(req([file("a", "S1"), file("b", "S2")]));
    const r = (await s.search(req([file("a", "S1"), file("b", "S2")], { sources: [sources[0], { id: "S2", title: "Two", deletedAt: 9 } as never] })))!;
    expect(r.results.map((x) => x.fileId)).toEqual(["a"]);
    expect(reads).toEqual(["a", "b"]);
  });
  it("a new query starts from scratch", async () => {
    const { s, reads } = setup();
    await s.search(req([file("a", "S1")]));
    await s.search(req([file("a", "S1")], { query: "here" }));
    expect(reads).toEqual(["a", "a"]);
  });
});

/* ---------- folding and snippets ---------- */

describe("foldMapped", () => {
  it("folds like foldText for ordinary text", () => {
    for (const t of ["Café  Crème\n\tBrûlée", "SOFT­hyphen", "Ünïcödé — mixed CASE", "  leading and trailing  "]) expect(foldMapped(t).text).toBe(foldText(t));
  });
  it("maps every folded character back to its original position", () => {
    const { text, map } = foldMapped("Á  b");
    expect(text).toBe("a b");
    expect(map).toEqual([0, 1, 3, 4]);
  });
});

describe("snippets keep the original spelling", () => {
  it("phraseSnippet marks the match in original case and accents, with context", () => {
    const seg = phraseSnippet("Before. The Café Effect was strong.", "cafe effect")!;
    expect(seg.find((x) => x.hit)!.text).toBe("Café Effect");
    expect(seg.map((x) => x.text).join("")).toBe("Before. The Café Effect was strong.");
  });
  it("adds ellipses when the text is cut", () => {
    const long = `${"x".repeat(200)} needle ${"y".repeat(200)}`;
    const seg = phraseSnippet(long, "needle")!;
    expect(seg[0].text.startsWith("…")).toBe(true);
    expect(seg[seg.length - 1].text.endsWith("…")).toBe(true);
  });
  it("returns null when the phrase is absent", () => {
    expect(phraseSnippet("nothing", "zebra")).toBeNull();
  });
  it("markWords marks every occurrence of every word", () => {
    const { segments, found } = markWords("Ada Lovelace, Ada Byron", ["ada", "byron", "zz"]);
    expect(segments.filter((s) => s.hit).map((s) => s.text)).toEqual(["Ada", "Ada", "Byron"]);
    expect([...found].sort()).toEqual(["ada", "byron"]);
  });
});

/* ---------- evidence, notes and source metadata ---------- */

const ev = (id: string, over: Partial<Evidence> = {}): Evidence => ({
  id, sourceId: "S1", type: "quotation", excerpt: "", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0, ...over,
});
const lib: Source[] = [
  src("S1", { title: "Sleep and Memory", authors: [{ given: "Ada", family: "Smith" }], year: 2020, containerTitle: "Nature", doi: "10.1000/sleep" }),
  src("S2", { title: "Deleted Study", authors: [{ given: "Bo", family: "Jones" }], year: 2019, deletedAt: T0 + 1 }),
  src("S3", { title: "Other work", authors: [{ family: "World Health Organization" }], year: 2021, publisher: "WHO Press" }),
];
const scope = (over: Partial<ResearchScope> = {}): ResearchScope => ({ query: "sleep spindles", sources: lib, includeDeleted: false, ...over });

describe("unified search: excerpts and notes are separate result types", () => {
  const list = [
    ev("e1", { excerpt: "Sleep spindles predict recall.", notes: "Compare with the sleep spindles work.", updatedAt: T0 + 3 }),
    ev("e2", { excerpt: "Unrelated text.", notes: "My note on sleep spindles here.", updatedAt: T0 + 2 }),
    ev("e3", { excerpt: "Sleep spindles in a deleted source.", sourceId: "S2", updatedAt: T0 + 1 }),
    ev("e4", { excerpt: "Sleep spindles, missing source.", sourceId: "S-gone" }),
  ];
  it("finds the phrase in excerpts and in notes, labelled by where it was found", () => {
    const r = searchMemory(list, scope());
    expect(r.excerpts.map((m) => [m.kind, m.evidenceId])).toEqual([["excerpt", "e1"]]);
    expect(r.notes.map((m) => [m.kind, m.evidenceId])).toEqual([["note", "e1"], ["note", "e2"]]);
  });
  it("counts occurrences in a field", () => {
    const r = searchMemory([ev("x", { excerpt: "sleep spindles and sleep spindles" })], scope());
    expect(r.excerpts[0].count).toBe(2);
  });
  it("orders by most recently edited", () => {
    const r = searchMemory(list, scope());
    expect(r.notes.map((m) => m.evidenceId)).toEqual(["e1", "e2"]);
  });
  it("excludes evidence of deleted and missing sources by default, and labels them when included", () => {
    const r = searchMemory(list, scope({ includeDeleted: true }));
    expect(r.excerpts.map((m) => [m.evidenceId, m.sourceState])).toEqual([["e1", "active"], ["e3", "deleted"], ["e4", "missing"]]);
  });
  it("can be limited to one source", () => {
    expect(searchMemory(list, scope({ sourceId: "S2", includeDeleted: true })).excerpts.map((m) => m.evidenceId)).toEqual(["e3"]);
  });
  it("carries the PDF reference so the result can open the page", () => {
    const r = searchMemory([ev("p", { excerpt: "sleep spindles", pdf: { fileId: "pdf-1", page: 4 }, origin: "pdf" })], scope());
    expect(r.excerpts[0].pdf).toEqual({ fileId: "pdf-1", page: 4 });
  });
  it("needs the minimum query length", () => {
    expect(searchMemory(list, scope({ query: " s " }))).toEqual({ excerpts: [], notes: [], sources: [] });
  });
  it("never changes the records it searches", () => {
    const before = JSON.stringify([list, lib]);
    searchMemory(list, scope({ includeDeleted: true }));
    expect(JSON.stringify([list, lib])).toBe(before);
  });
  it("reflects an edited record at once (records are replaced, so cached folding is never stale)", () => {
    let records = [ev("e1", { excerpt: "Sleep spindles." })];
    expect(searchMemory(records, scope()).excerpts).toHaveLength(1);
    const edited = updateEvidence(records, "e1", { type: "quotation", excerpt: "Nothing relevant.", notes: "", tags: [] }, T0 + 9);
    if (!edited.ok) throw new Error("edit failed");
    records = edited.evidence;
    expect(searchMemory(records, scope()).excerpts).toHaveLength(0);
  });
  it("builds snippets in the original spelling for the shown results", () => {
    const seg = evidenceSnippet({ excerpt: "Before. Sleep Spindles predict recall.", notes: "" }, "excerpt", "sleep spindles");
    expect(seg.find((s) => s.hit)!.text).toBe("Sleep Spindles");
  });
});

describe("exact phrase (unified search) versus all words (Evidence tab): two behaviours, tested independently", () => {
  const list = [ev("a", { excerpt: "Spindles appear during deep sleep." }), ev("b", { excerpt: "Sleep spindles appear." })];
  it("unified search matches the words only as one phrase, in order", () => {
    expect(searchMemory(list, scope({ query: "sleep spindles" })).excerpts.map((m) => m.evidenceId)).toEqual(["b"]);
  });
  it("the Evidence tab's filter matches every word in any order, unchanged", () => {
    expect(queryEvidence(list, [], { text: "sleep spindles" }).map((e) => e.id).sort()).toEqual(["a", "b"]);
  });
  it("unified search ignores case, accents and line breaks within the phrase", () => {
    expect(searchMemory([ev("c", { excerpt: "SLÉEP\nspindles" })], scope()).excerpts).toHaveLength(1);
  });
});

describe("unified search: source metadata", () => {
  it("matches every word across fields, in any order, and says which fields matched", () => {
    const r = searchMemory([], scope({ query: "smith 2020" }));
    expect(r.sources.map((m) => [m.sourceId, m.fields])).toEqual([["S1", ["authors", "year"]]]);
  });
  it("searches title, publication, DOI and publisher", () => {
    expect(searchMemory([], scope({ query: "nature" })).sources.map((m) => m.fields)).toEqual([["containerTitle"]]);
    expect(searchMemory([], scope({ query: "10.1000" })).sources.map((m) => m.sourceId)).toEqual(["S1"]);
    expect(searchMemory([], scope({ query: "who press" })).sources.map((m) => [m.sourceId, m.fields])).toEqual([["S3", ["publisher"]]]);
    expect(searchMemory([], scope({ query: "memory" })).sources.map((m) => m.fields)).toEqual([["title"]]);
  });
  it("requires every word somewhere", () => {
    expect(searchMemory([], scope({ query: "smith 1999" })).sources).toEqual([]);
  });
  it("excludes deleted sources by default and includes them, labelled, when asked", () => {
    expect(searchMemory([], scope({ query: "study" })).sources).toEqual([]);
    expect(searchMemory([], scope({ query: "study", includeDeleted: true })).sources).toEqual([{ kind: "source", sourceId: "S2", sourceState: "deleted", fields: ["title"] }]);
  });
  it("highlights the matched words in each field, in the original spelling", () => {
    const f = sourceFields(lib[0], ["authors", "year"], "smith 2020");
    expect(f.map((x) => [x.label, x.segments.filter((s) => s.hit).map((s) => s.text)])).toEqual([["Authors", ["Smith"]], ["Year", ["2020"]]]);
  });
  it("reflects a renamed source at once", () => {
    const renamed = lib.map((s) => (s.id === "S3" ? { ...s, title: "Sleep atlas" } : s));
    expect(searchMemory([], scope({ query: "atlas", sources: renamed })).sources.map((m) => m.sourceId)).toEqual(["S3"]);
  });
});

describe("constants are unchanged from M3-H", () => {
  it("keeps the default limits", () => {
    expect(MAX_HITS).toBe(200);
    expect(MAX_HITS_PER_FILE).toBe(20);
  });
});

describe("an explicit search reads stored text again (forget)", () => {
  const sources = [{ id: "S1", title: "One" }];
  it("reports text removed outside the app as unreadable after forget(), while live updates reuse the cache", async () => {
    const text: Record<string, string[] | undefined> = { a: ["sleep here"] };
    const reads: string[] = [];
    const s = createScanSearcher(async (id) => { reads.push(id); return text[id]; }, instant);
    const req: SearchRequest = { query: "sleep", files: [file("a", "S1")], sources, includeDeleted: false };
    await s.search(req);
    text.a = undefined; // the stored text disappears without any change to the file record
    const live = (await s.search(req))!;
    expect(reads).toEqual(["a"]);
    expect(live.results).toHaveLength(1);
    s.forget!();
    const explicit = (await s.search(req))!;
    expect(reads).toEqual(["a", "a"]);
    expect(explicit.results).toEqual([]);
    expect(explicit.skipped).toEqual([{ fileId: "a", filename: "a.pdf", reason: "unreadable" }]);
  });
});
