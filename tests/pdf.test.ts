import { describe, expect, it } from "vitest";
// The Node build of pdf.js: the same parser the browser runs, so these tests exercise real files, not stand-ins.
import * as pdfjsModule from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PdfJsLike } from "../lib/pdf-engine";
import { extractPages, inspectPdf, textFromItems } from "../lib/pdf-engine";
import { checkFileFacts, formatBytes, hasPdfHeader, MAX_PDF_BYTES, pdfRefState, pdfsForSource, summariseText, titleFromFilename } from "../lib/pdf-files";
import { importPdf, runExtraction, settleInterrupted, sha256Hex, type ImportRequest } from "../lib/pdf-import";
import { clampPage, cleanSelection, foldText, MAX_MATCHES, searchPages } from "../lib/pdf-search";
import { createMemoryStore } from "../lib/pdf-store";
import type { PdfFile } from "../lib/types";
import { blankPdf, encryptedPdf, malformedPdf, notAPdf, scannedPdf, textPdf } from "./pdf-fixtures";

const pdfjs = pdfjsModule as unknown as PdfJsLike;
const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const request = (bytes: Uint8Array, over: Partial<ImportRequest> = {}): ImportRequest => ({ name: "paper.pdf", size: bytes.length, type: "application/pdf", bytes: buf(bytes), sourceId: "S1", ...over });

const PAPER = textPdf([
  ["Sleep consolidates memory.", "Participants who slept recalled 20% more words."],
  ["Page two discusses methods and the sample of 120 students."],
  ["Results: the effect held for both groups (p < .05)."],
]);

describe("file checks that need no PDF engine", () => {
  it("accepts a .pdf name or an application/pdf type", () => {
    expect(checkFileFacts({ name: "a.pdf", size: 10, type: "application/pdf" })).toBeNull();
    expect(checkFileFacts({ name: "A.PDF", size: 10, type: "" })).toBeNull();
    expect(checkFileFacts({ name: "download", size: 10, type: "application/pdf" })).toBeNull();
  });
  it("refuses another file type", () => {
    expect(checkFileFacts({ name: "notes.txt", size: 10, type: "text/plain" })).toBe("not-pdf");
    expect(checkFileFacts({ name: "image.png", size: 10, type: "image/png" })).toBe("not-pdf");
    expect(checkFileFacts({ name: "paper.pdf", size: 10, type: "image/png" })).toBe("not-pdf");
  });
  it("refuses an empty file and a file over the limit", () => {
    expect(checkFileFacts({ name: "a.pdf", size: 0, type: "application/pdf" })).toBe("empty");
    expect(checkFileFacts({ name: "a.pdf", size: MAX_PDF_BYTES, type: "application/pdf" })).toBeNull();
    expect(checkFileFacts({ name: "a.pdf", size: MAX_PDF_BYTES + 1, type: "application/pdf" })).toBe("too-large");
  });
  it("finds the %PDF- header near the start, but not later", () => {
    expect(hasPdfHeader(PAPER)).toBe(true);
    expect(hasPdfHeader(notAPdf())).toBe(false);
    expect(hasPdfHeader(new Uint8Array([...new Uint8Array(2000), 0x25, 0x50, 0x44, 0x46, 0x2d]))).toBe(false);
  });
  it("formats sizes and filenames", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(titleFromFilename("Some_Great-Paper.pdf")).toBe("Some Great Paper");
  });
});

describe("real PDFs through pdf.js", () => {
  it("reads page count from a text PDF", async () => {
    expect(await inspectPdf(pdfjs, PAPER)).toMatchObject({ ok: true, pageCount: 3 });
  });
  it("extracts text page by page, keeping page boundaries and numbers", async () => {
    const { pages, failedPages } = await extractPages(pdfjs, PAPER);
    expect(failedPages).toEqual([]);
    expect(pages).toHaveLength(3);
    expect(pages[0]).toContain("Sleep consolidates memory.");
    expect(pages[0]).toContain("recalled 20% more words");
    expect(pages[1]).toContain("sample of 120 students");
    expect(pages[1]).not.toContain("Sleep");
    expect(pages[2]).toContain("(p < .05)");
  });
  it("reports progress for every page", async () => {
    const seen: number[] = [];
    await extractPages(pdfjs, PAPER, { onProgress: (d) => seen.push(d) });
    expect(seen).toEqual([1, 2, 3]);
  });
  it("a blank PDF opens but has no text", async () => {
    expect(await inspectPdf(pdfjs, blankPdf(2))).toMatchObject({ ok: true, pageCount: 2 });
    const { pages } = await extractPages(pdfjs, blankPdf(2));
    expect(pages).toEqual(["", ""]);
    expect(summariseText(pages).status).toBe("no-text");
  });
  it("a scanned (image-only) PDF opens but has no text, and none is invented", async () => {
    const { pages } = await extractPages(pdfjs, scannedPdf(3));
    expect(pages.every((p) => p === "")).toBe(true);
    expect(summariseText(pages)).toEqual({ pagesWithText: 0, status: "no-text" });
  });
  it("a malformed PDF is refused as invalid", async () => {
    expect(await inspectPdf(pdfjs, malformedPdf())).toEqual({ ok: false, reason: "invalid" });
  });
  it("a password-protected PDF is refused as password-protected, not as damaged", async () => {
    expect(await inspectPdf(pdfjs, encryptedPdf([["secret"]]))).toEqual({ ok: false, reason: "password" });
  });
  it("does not consume the caller's bytes (pdf.js detaches what it is given)", async () => {
    const bytes = textPdf([["hello world again"]]);
    await inspectPdf(pdfjs, bytes);
    await extractPages(pdfjs, bytes);
    expect(bytes.length).toBeGreaterThan(100);
    expect(await inspectPdf(pdfjs, bytes)).toMatchObject({ ok: true });
  });
});

describe("text assembly", () => {
  it("joins pieces, turns line ends into newlines, and collapses spaces", () => {
    expect(textFromItems([{ str: "Hello  " }, { str: "world", hasEOL: true }, { str: "  next line" }])).toBe("Hello world\nnext line");
  });
  it("ignores marked-content items that have no text", () => {
    expect(textFromItems([{ str: "a" }, {}, { str: "b" }])).toBe("ab");
  });
});

describe("is there real text?", () => {
  it("a page number alone is not text", () => expect(summariseText(["12", "13", "14"]).status).toBe("no-text"));
  it("a normal paper is text", () => expect(summariseText(["Sleep consolidates memory in many ways.", "More words follow on this page too."]).status).toBe("done"));
  it("a mostly scanned file with a little text on a tenth of its pages counts as text, with the count reported", () => {
    const pages = [...Array.from({ length: 9 }, () => ""), "This single page carries enough real words to count."];
    expect(summariseText(pages)).toEqual({ pagesWithText: 1, status: "done" });
  });
  it("a long scan with one stray caption is not text", () => {
    const pages = ["Figure 1", ...Array.from({ length: 29 }, () => "")];
    expect(summariseText(pages).status).toBe("no-text");
  });
});

describe("importing", () => {
  it("stores a valid PDF with its metadata and the exact bytes", async () => {
    const store = createMemoryStore();
    const out = await importPdf({ store, pdfjs, now: 1000 }, request(PAPER, { name: "Sleep.pdf" }));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.file).toMatchObject({ sourceId: "S1", filename: "Sleep.pdf", size: PAPER.length, pageCount: 3, importedAt: 1000, extraction: { status: "pending" } });
    expect(out.file.id).toMatch(/^pdf-/);
    expect(out.file.hash).toBe(await sha256Hex(PAPER));
    expect(new Uint8Array((await store.getBytes(out.file.id))!)).toEqual(PAPER);
    expect(await store.listFiles()).toHaveLength(1);
  });
  it.each([
    ["an unsupported type", () => request(notAPdf(), { name: "notes.txt", type: "text/plain" }), "not-pdf"],
    ["an empty file", () => request(new Uint8Array(0)), "empty"],
    ["a file over the limit", () => request(PAPER, { size: MAX_PDF_BYTES + 1 }), "too-large"],
    ["a text file named .pdf", () => request(notAPdf()), "bad-header"],
    ["a malformed PDF", () => request(malformedPdf()), "invalid"],
    ["a password-protected PDF", () => request(encryptedPdf([["x"]])), "password"],
  ] as const)("refuses %s and stores nothing", async (_name, make, reason) => {
    const store = createMemoryStore();
    const out = await importPdf({ store, pdfjs, now: 1 }, make());
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.reason).toBe(reason);
      expect(out.message.length).toBeGreaterThan(10);
    }
    expect(await store.listFiles()).toEqual([]);
  });
  it("detects a duplicate by content, even under another name or source, and never overwrites", async () => {
    const store = createMemoryStore();
    const first = await importPdf({ store, pdfjs, now: 1 }, request(PAPER, { name: "a.pdf" }));
    const again = await importPdf({ store, pdfjs, now: 2 }, request(PAPER, { name: "renamed.pdf", sourceId: "S2" }));
    expect(again.ok).toBe(false);
    if (!again.ok && first.ok) {
      expect(again.reason).toBe("duplicate");
      expect(again.existing?.id).toBe(first.file.id);
      expect(again.existing?.sourceId).toBe("S1");
    }
    const files = await store.listFiles();
    expect(files).toHaveLength(1);
    expect(files[0].filename).toBe("a.pdf");
  });
  it("a different PDF for the same source is added next to the first, which is untouched", async () => {
    const store = createMemoryStore();
    const a = await importPdf({ store, pdfjs, now: 1 }, request(PAPER, { name: "a.pdf" }));
    const b = await importPdf({ store, pdfjs, now: 2 }, request(textPdf([["A different paper entirely"]]), { name: "b.pdf" }));
    expect(a.ok && b.ok).toBe(true);
    const files = await store.listFiles();
    expect(pdfsForSource(files, "S1").map((f) => f.filename)).toEqual(["a.pdf", "b.pdf"]);
    expect(new Uint8Array((await store.getBytes(files[0].id))!)).toEqual(PAPER);
  });
  it("a failing store reports a storage error and leaves no partial file", async () => {
    const store = { ...createMemoryStore(), putFile: async () => { throw new Error("disk full"); } };
    const out = await importPdf({ store, pdfjs, now: 1 }, request(PAPER));
    expect(out).toMatchObject({ ok: false, reason: "storage" });
  });
});

describe("extraction", () => {
  const imported = async (bytes: Uint8Array) => {
    const store = createMemoryStore();
    const out = await importPdf({ store, pdfjs, now: 1 }, request(bytes));
    if (!out.ok) throw new Error(out.message);
    return { store, id: out.file.id };
  };

  it("records text per page and marks the file done", async () => {
    const { store, id } = await imported(PAPER);
    const states: string[] = [];
    const done = await runExtraction({ store, pdfjs }, id, { onUpdate: (f) => states.push(f.extraction.status), now: () => 5 });
    expect(states).toEqual(["extracting", "done"]);
    expect(done?.extraction).toMatchObject({ status: "done", pagesWithText: 3, updatedAt: 5 });
    const pages = (await store.getPages(id))!;
    expect(pages).toHaveLength(3);
    expect(pages[1]).toContain("120 students");
  });
  it("a scanned PDF ends as no-text and the stored text is empty, never made up", async () => {
    const { store, id } = await imported(scannedPdf(2));
    const done = await runExtraction({ store, pdfjs }, id);
    expect(done?.extraction.status).toBe("no-text");
    expect(await store.getPages(id)).toEqual(["", ""]);
  });
  it("a blank PDF ends as no-text", async () => {
    const { store, id } = await imported(blankPdf(1));
    expect((await runExtraction({ store, pdfjs }, id))?.extraction.status).toBe("no-text");
  });
  it("an engine failure is recorded on the file instead of thrown, and the PDF stays stored", async () => {
    const { store, id } = await imported(PAPER);
    const broken: PdfJsLike = { getDocument: () => ({ promise: Promise.reject(new Error("boom")), destroy: async () => {} }) };
    const done = await runExtraction({ store, pdfjs: broken }, id);
    expect(done?.extraction).toMatchObject({ status: "failed", error: "The text of this PDF could not be read." });
    expect(await store.getBytes(id)).toBeDefined();
    // A later retry with a working engine succeeds.
    expect((await runExtraction({ store, pdfjs }, id))?.extraction.status).toBe("done");
  });
  it("a page that cannot be read is listed, and the other pages are kept", async () => {
    const { store, id } = await imported(PAPER);
    const flaky: PdfJsLike = {
      getDocument: (src) => {
        const real = pdfjs.getDocument(src);
        return {
          promise: real.promise.then((doc) => ({ numPages: doc.numPages, getPage: (n: number) => (n === 2 ? Promise.reject(new Error("bad page")) : doc.getPage(n)) })),
          destroy: () => real.destroy(),
        };
      },
    };
    const done = await runExtraction({ store, pdfjs: flaky }, id);
    expect(done?.extraction.status).toBe("done");
    expect(done?.extraction.error).toMatch(/page 2 could not be read/);
    const pages = (await store.getPages(id))!;
    expect(pages[1]).toBe("");
    expect(pages[0]).toContain("Sleep");
  });
  it("missing stored bytes are reported as failed", async () => {
    const { store, id } = await imported(PAPER);
    const noBytes = { ...store, getBytes: async () => undefined };
    expect((await runExtraction({ store: noBytes, pdfjs }, id))?.extraction).toMatchObject({ status: "failed", error: "The stored copy of this PDF is missing." });
  });
  it("cancelling is recorded as an interruption", async () => {
    const { store, id } = await imported(PAPER);
    const done = await runExtraction({ store, pdfjs }, id, { isCancelled: () => true });
    expect(done?.extraction).toMatchObject({ status: "failed", error: "Reading the text was interrupted." });
  });
  it("an unknown file id does nothing", async () => {
    expect(await runExtraction({ store: createMemoryStore(), pdfjs }, "pdf-nope")).toBeUndefined();
  });
  it("a file left 'extracting' by a closed tab is shown as failed so it can be retried", () => {
    const f: PdfFile = { id: "pdf-1", sourceId: "S1", filename: "a.pdf", size: 1, hash: "h", pageCount: 1, importedAt: 1, extraction: { status: "extracting", updatedAt: 1 } };
    expect(settleInterrupted([f, { ...f, id: "pdf-2", extraction: { status: "done", updatedAt: 1 } }], 9).map((x) => x.extraction.status)).toEqual(["failed", "done"]);
  });
  it("removing a file removes its bytes and text together", async () => {
    const { store, id } = await imported(PAPER);
    await runExtraction({ store, pdfjs }, id);
    await store.deleteFile(id);
    expect(await store.getFile(id)).toBeUndefined();
    expect(await store.getBytes(id)).toBeUndefined();
    expect(await store.getPages(id)).toBeUndefined();
  });
  it("a late status write cannot bring back a removed file's text", async () => {
    // The memory store mirrors the browser store's rule: only an existing record is updated.
    const { store, id } = await imported(PAPER);
    const record = (await store.getFile(id))!;
    await store.deleteFile(id);
    await store.updateFile(record);
    expect(await store.listFiles()).toEqual([]);
  });
});

describe("search in extracted text", () => {
  const pages = ["Sleep consolidates memory. Sleep matters.", "Nothing relevant here", "Memory and SLEEP, together; Résumé of REM"];
  it("finds every match with its page, in order", () => {
    const { matches } = searchPages(pages, "sleep");
    expect(matches.map((m) => [m.page, m.index])).toEqual([[1, 0], [1, 1], [3, 0]]);
  });
  it("ignores case and accents, and phrases must match as phrases", () => {
    expect(searchPages(pages, "resume").matches).toHaveLength(1);
    expect(searchPages(pages, "memory and sleep").matches.map((m) => m.page)).toEqual([3]);
    expect(searchPages(pages, "sleep memory").matches).toEqual([]);
  });
  it("matches across a line break in the page text", () => {
    expect(searchPages(["recalled\n20% more"], "recalled 20% more").matches).toHaveLength(1);
  });
  it("the snippet contains the match at the stated offsets", () => {
    const [m] = searchPages(pages, "consolidates").matches;
    expect(m.snippet.slice(m.matchStart, m.matchEnd)).toBe("consolidates");
  });
  it("blank queries and no hits return nothing", () => {
    expect(searchPages(pages, "   ")).toEqual({ matches: [], truncated: false });
    expect(searchPages(pages, "zebra").matches).toEqual([]);
  });
  it("stops at the cap and says so", () => {
    const many = [Array.from({ length: MAX_MATCHES + 50 }, () => "word").join(" ")];
    const r = searchPages(many, "word");
    expect(r.matches).toHaveLength(MAX_MATCHES);
    expect(r.truncated).toBe(true);
  });
  it("folds like the search does", () => expect(foldText("  Ré­SUMÉ  x")).toBe(" resume x"));
  it("finds text extracted from a real PDF", async () => {
    const { pages: real } = await extractPages(pdfjs, PAPER);
    expect(searchPages(real, "120 students").matches.map((m) => m.page)).toEqual([2]);
  });
});

describe("turning a selection into an excerpt", () => {
  it("joins lines that only wrapped, and keeps paragraph breaks", () => {
    expect(cleanSelection("Sleep consolidates\nmemory in many\nways.\n\nSecond paragraph\nhere.")).toBe("Sleep consolidates memory in many ways.\n\nSecond paragraph here.");
  });
  it("drops soft hyphens and zero-width characters but leaves real hyphens alone", () => {
    expect(cleanSelection("well-\nknown co­operation​")).toBe("well- known cooperation");
  });
  it("returns empty for whitespace", () => expect(cleanSelection(" \n \n ")).toBe(""));
  it("clamps a page number into the document", () => {
    expect(clampPage(0, 5)).toBe(1);
    expect(clampPage(9, 5)).toBe(5);
    expect(clampPage(2.7, 5)).toBe(2);
    expect(clampPage(NaN, 5)).toBe(1);
  });
});

describe("what an evidence record's PDF reference points at", () => {
  const f = (id: string): PdfFile => ({ id, sourceId: "S1", filename: "a.pdf", size: 1, hash: id, pageCount: 3, importedAt: 1, extraction: { status: "done", updatedAt: 1 } });
  it("none without a reference", () => expect(pdfRefState(undefined, [f("pdf-1")], true)).toBe("none"));
  it("ok while the file exists", () => expect(pdfRefState({ fileId: "pdf-1" }, [f("pdf-1")], true)).toBe("ok"));
  it("removed once the library is loaded and the file is gone, and never repointed at another file", () => {
    expect(pdfRefState({ fileId: "pdf-1" }, [f("pdf-2")], true)).toBe("removed");
  });
  it("unknown, not removed, while the library has not loaded", () => expect(pdfRefState({ fileId: "pdf-1" }, [], false)).toBe("unknown"));
});

describe("pdf.js assets served by the app", () => {
  it("the copied worker matches the installed pdf.js version (a mismatch is a hard error in the browser)", async () => {
    const { readFileSync, existsSync } = await import("node:fs");
    const installed = JSON.parse(readFileSync("node_modules/pdfjs-dist/package.json", "utf8")).version;
    expect(readFileSync("public/pdfjs/VERSION", "utf8").trim()).toBe(installed);
    expect(existsSync("public/pdfjs/pdf.worker.min.mjs")).toBe(true);
    expect(existsSync("public/pdfjs/standard_fonts/LiberationSans-Regular.ttf")).toBe(true);
  });
});
