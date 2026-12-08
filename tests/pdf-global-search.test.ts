import { describe, expect, it } from "vitest";
import { createScanSearcher, MAX_HITS, MAX_HITS_PER_FILE, MIN_QUERY, sourceStateOf, type SearchRequest } from "../lib/pdf-global-search";
import { searchPages } from "../lib/pdf-search";
import { createMemoryStore } from "../lib/pdf-store";
import * as pdfjsModule from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractPages, inspectPdf, type PdfJsLike } from "../lib/pdf-engine";
import { textPdf } from "./pdf-fixtures";
import type { ExtractionStatus, PdfFile } from "../lib/types";

const file = (id: string, sourceId: string, filename = `${id}.pdf`, status: ExtractionStatus = "done"): PdfFile => ({ id, sourceId, filename, size: 1000, hash: id, pageCount: 3, importedAt: 1, extraction: { status, updatedAt: 1 } });
const sources = [
  { id: "S1", title: "Beta paper", deletedAt: undefined as number | undefined },
  { id: "S2", title: "Alpha paper", deletedAt: undefined as number | undefined },
  { id: "S3", title: "Deleted paper", deletedAt: 5 as number | undefined },
];
const TEXT: Record<string, string[]> = {
  a: ["Sleep consolidates memory.", "Nothing here.", "More sleep and more memory, sleep again."],
  b: ["The memory trace.", "Café notes."],
  c: ["Sleep in a deleted source."],
  d: ["unrelated"],
};
const read = async (id: string) => TEXT[id];
const req = (over: Partial<SearchRequest> = {}): SearchRequest => ({ query: "sleep", files: [file("a", "S1"), file("b", "S2"), file("c", "S3"), file("d", "S2")], sources, includeDeleted: false, ...over });
const instant = { yieldToUi: async () => {} };

describe("global search over page text", () => {
  const s = createScanSearcher(read, instant);
  it("finds matches with source, filename, page, index and snippet, grouped by PDF", async () => {
    const r = (await s.search(req()))!;
    expect(r.results.map((x) => x.filename)).toEqual(["a.pdf"]);
    const a = r.results[0];
    expect(a.sourceTitle).toBe("Beta paper");
    expect(a.hits.map((h) => [h.page, h.index])).toEqual([[1, 0], [3, 0], [3, 1]]);
    expect(a.hits[0].snippet.slice(a.hits[0].matchStart, a.hits[0].matchEnd)).toBe("sleep");
    expect(r.hitCount).toBe(3);
    expect(r.searched).toBe(3);
  });
  it("numbers matches exactly as the reader's own search does", async () => {
    const r = (await s.search(req({ query: "memory" })))!;
    const direct = searchPages(TEXT.a, "memory").matches;
    expect(r.results.find((x) => x.fileId === "a")!.hits.map((h) => [h.page, h.index])).toEqual(direct.map((m) => [m.page, m.index]));
  });
  it("lists files by source title, then filename, whatever order they were given", async () => {
    const r = (await s.search(req({ query: "memory", files: [file("a", "S1"), file("b", "S2")] })))!;
    expect(r.results.map((x) => x.sourceTitle)).toEqual(["Alpha paper", "Beta paper"]);
  });
  it("ignores case and accents", async () => {
    expect(((await s.search(req({ query: "CAFE" })))!).hitCount).toBe(1);
  });
  it("needs a minimum query and returns nothing for less", async () => {
    expect(MIN_QUERY).toBe(2);
    const r = (await s.search(req({ query: " s " })))!;
    expect(r.hitCount).toBe(0);
    expect(r.searched).toBe(0);
  });
  it("matches nothing: no results, nothing skipped", async () => {
    const r = (await s.search(req({ query: "zebra" })))!;
    expect(r.results).toEqual([]);
    expect(r.skipped).toEqual([]);
    expect(r.searched).toBe(3);
  });
});

describe("deleted sources and filters", () => {
  const s = createScanSearcher(read, instant);
  it("excludes deleted sources' PDFs by default and includes them when asked", async () => {
    expect(((await s.search(req()))!).results.some((x) => x.fileId === "c")).toBe(false);
    const withDeleted = (await s.search(req({ includeDeleted: true })))!;
    const c = withDeleted.results.find((x) => x.fileId === "c")!;
    expect(c.sourceState).toBe("deleted");
    expect(c.sourceTitle).toBe("Deleted paper");
  });
  it("never changes the sources it was given (including deleted ones does not restore anything)", async () => {
    const before = JSON.stringify(sources);
    await s.search(req({ includeDeleted: true }));
    expect(JSON.stringify(sources)).toBe(before);
    expect(sources[2].deletedAt).toBe(5);
  });
  it("treats a file with no source record like a deleted one, labelled as missing", async () => {
    const f = [file("a", "S-gone")];
    expect(((await s.search(req({ files: f })))!).results).toEqual([]);
    const r = (await s.search(req({ files: f, includeDeleted: true })))!;
    expect(r.results[0].sourceState).toBe("missing");
    expect(sourceStateOf(f[0], sources)).toBe("missing");
  });
  it("can be limited to one source", async () => {
    const r = (await s.search(req({ query: "memory", sourceId: "S2" })))!;
    expect(r.results.map((x) => x.fileId)).toEqual(["b"]);
  });
});

describe("files that cannot be searched are reported, never silently dropped", () => {
  const s = createScanSearcher(read, instant);
  it("reports pending, failed, scanned and unreadable files with their reasons", async () => {
    const files = [file("a", "S1"), file("p", "S1", "p.pdf", "extracting"), file("q", "S1", "q.pdf", "pending"), file("f", "S1", "f.pdf", "failed"), file("n", "S1", "n.pdf", "no-text"), file("gone", "S1", "gone.pdf")];
    const r = (await s.search(req({ files })))!;
    expect(Object.fromEntries(r.skipped.map((x) => [x.filename, x.reason]))).toEqual({ "p.pdf": "pending", "q.pdf": "pending", "f.pdf": "failed", "n.pdf": "no-text", "gone.pdf": "unreadable" });
    expect(r.results.map((x) => x.fileId)).toEqual(["a"]);
  });
  it("treats a read that throws, or text that is not a list of strings, as unreadable and carries on", async () => {
    const bad = createScanSearcher(async (id) => { if (id === "x") throw new Error("idb"); if (id === "y") return [1, 2] as unknown as string[]; return TEXT[id]; }, instant);
    const r = (await bad.search(req({ files: [file("x", "S1"), file("y", "S1"), file("a", "S1")] })))!;
    expect(r.skipped.map((x) => x.reason)).toEqual(["unreadable", "unreadable"]);
    expect(r.results.map((x) => x.fileId)).toEqual(["a"]);
  });
  it("only reports skipped files that are in scope", async () => {
    const files = [file("c", "S3", "c.pdf", "failed")];
    expect(((await s.search(req({ files })))!).skipped).toEqual([]);
    expect(((await s.search(req({ files, includeDeleted: true })))!).skipped).toHaveLength(1);
  });
});

describe("limits", () => {
  it("caps hits per file and says how many there are", async () => {
    const many = createScanSearcher(async () => [Array.from({ length: 60 }, () => "word").join(" ")], instant);
    const r = (await many.search(req({ query: "word", files: [file("m", "S1")] })))!;
    expect(r.results[0].hits).toHaveLength(MAX_HITS_PER_FILE);
    expect(r.results[0].total).toBe(60);
    expect(r.hitCount).toBe(MAX_HITS_PER_FILE);
  });
  it("stops at the overall limit and marks the result truncated, so later files are known to be unsearched", async () => {
    const files = Array.from({ length: 30 }, (_, i) => file(`f${i}`, "S1", `f${String(i).padStart(2, "0")}.pdf`));
    const reads: string[] = [];
    const many = createScanSearcher(async (id) => { reads.push(id); return [Array.from({ length: 20 }, () => "word").join(" ")]; }, instant);
    const r = (await many.search(req({ query: "word", files })))!;
    expect(r.hitCount).toBe(MAX_HITS);
    expect(r.truncated).toBe(true);
    expect(reads.length).toBe(MAX_HITS / MAX_HITS_PER_FILE);
  });
  it("is not marked truncated when everything fit", async () => {
    expect(((await createScanSearcher(read, instant).search(req()))!).truncated).toBe(false);
  });
});

describe("cancellation and responsiveness", () => {
  it("returns null once cancelled, before reading more files", async () => {
    const signal = { aborted: false };
    const reads: string[] = [];
    const s = createScanSearcher(async (id) => { reads.push(id); if (reads.length === 1) signal.aborted = true; return TEXT[id]; }, instant);
    const r = await s.search(req({ signal, query: "memory" }));
    expect(r).toBeNull();
    expect(reads.length).toBe(1);
  });
  it("returns null when cancelled while a file is being read", async () => {
    const signal = { aborted: false };
    const s = createScanSearcher(async (id) => { signal.aborted = true; return TEXT[id]; }, instant);
    expect(await s.search(req({ signal }))).toBeNull();
  });
  it("a stale search never overwrites a newer one: only the live search resolves with results", async () => {
    const s = createScanSearcher(read, instant);
    const first = { aborted: false };
    const p1 = s.search(req({ signal: first, query: "sleep" }));
    first.aborted = true; // the query changed
    const p2 = s.search(req({ query: "memory" }));
    expect(await p1).toBeNull();
    expect(((await p2)!).query).toBe("memory");
  });
  it("hands the main thread back during a long scan, on a time budget", async () => {
    let t = 0, yields = 0;
    const s = createScanSearcher(async () => { t += 5; return ["x"]; }, { now: () => t, yieldToUi: async () => { yields++; } });
    const files = Array.from({ length: 40 }, (_, i) => file(`f${i}`, "S1"));
    await s.search(req({ files, query: "zz" }));
    expect(yields).toBeGreaterThanOrEqual(10); // 40 files x 5 "ms" with a 12 ms slice
    expect(yields).toBeLessThan(40);
  });
  it("reports progress", async () => {
    const seen: string[] = [];
    await createScanSearcher(read, instant).search(req({ onProgress: (d, n) => seen.push(`${d}/${n}`) }));
    expect(seen[0]).toBe("0/3");
    expect(seen[seen.length - 1]).toBe("3/3");
  });
});

describe("with real PDFs through the real extractor", () => {
  it("finds text extracted by pdf.js from generated files, on the right page", async () => {
    const pdfjs = pdfjsModule as unknown as PdfJsLike;
    const store = createMemoryStore();
    const specs = { r1: textPdf([["Quantum entanglement is discussed."], ["Nothing."]]), r2: textPdf([["Filler"], ["Filler"], ["More quantum text on page three? Yes: quantum."]]) };
    const files: PdfFile[] = [];
    for (const [id, bytes] of Object.entries(specs)) {
      const info = await inspectPdf(pdfjs, bytes.slice());
      if (!info.ok) throw new Error("fixture");
      const { pages } = await extractPages(pdfjs, bytes.slice());
      await store.putPages(id, pages);
      files.push({ ...file(id, id === "r1" ? "S1" : "S2"), pageCount: info.pageCount });
    }
    const r = (await createScanSearcher((id) => store.getPages(id), instant).search(req({ files, query: "quantum" })))!;
    expect(r.results.map((x) => [x.fileId, x.hits.map((h) => h.page)])).toEqual([["r2", [3, 3]], ["r1", [1]]]);
  });
});
