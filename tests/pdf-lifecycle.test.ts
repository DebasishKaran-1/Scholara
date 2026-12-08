import { describe, expect, it } from "vitest";
import { deletionImpact, evidenceForPdf, keptSentence, leftoverIds, removalImpact, removalSentence, totalsOf, unattachedFiles } from "../lib/pdf-lifecycle";
import { createMemoryStore } from "../lib/pdf-store";
import { restoreSource, softDeleteSource } from "../lib/sources";
import { pdfRefState, pdfsForSource } from "../lib/pdf-files";
import { createEvidence } from "../lib/evidence";
import type { Evidence, PdfFile } from "../lib/types";
import { src, T0 } from "./helpers";

const file = (id: string, sourceId: string, size = 1000): PdfFile => ({ id, sourceId, filename: `${id}.pdf`, size, hash: id, pageCount: 3, importedAt: 1, extraction: { status: "done", updatedAt: 1 } });
const ev = (sourceId: string, fileId?: string): Evidence => {
  const r = createEvidence([], { sourceId, type: "note", excerpt: "x", ...(fileId ? { pdf: { fileId, page: 1 } } : {}) }, () => true, 1);
  if (!r.ok) throw new Error("setup");
  return r.record;
};

describe("what deleting a source leaves in place", () => {
  const files = [file("pdf-1", "S1", 1024 * 1024), file("pdf-2", "S1", 512 * 1024), file("pdf-3", "S2")];
  const evidence = [ev("S1", "pdf-1"), ev("S1"), ev("S2")];
  it("counts the source's PDFs, their size and its evidence, and nobody else's", () => {
    expect(deletionImpact("S1", files, evidence)).toEqual({ pdfs: { count: 2, bytes: 1536 * 1024 }, evidence: 2 });
    expect(deletionImpact("S9", files, evidence)).toEqual({ pdfs: { count: 0, bytes: 0 }, evidence: 0 });
  });
  it("states plainly that they are kept, and says nothing when there is nothing to keep", () => {
    expect(keptSentence(deletionImpact("S1", files, evidence))).toBe("Its 2 PDFs (1.5 MB) stay in this browser and 2 evidence records are kept.");
    expect(keptSentence({ pdfs: { count: 1, bytes: 2048 }, evidence: 0 })).toBe("Its 1 PDF (2.0 KB) stays in this browser.");
    expect(keptSentence({ pdfs: { count: 0, bytes: 0 }, evidence: 1 })).toBe("Its 1 evidence record is kept.");
    expect(keptSentence({ pdfs: { count: 0, bytes: 0 }, evidence: 0 })).toBe("");
  });
  it("deleting and restoring a source changes no PDF: the files are keyed by source id and are reconnected as they were", () => {
    const sources = [src("S1"), src("S2")];
    const deleted = softDeleteSource(sources, "S1", T0 + 1);
    expect(pdfsForSource(files, "S1").map((f) => f.id)).toEqual(["pdf-1", "pdf-2"]); // the file list is not an input to deletion
    expect(deleted.find((s) => s.id === "S1")?.deletedAt).toBeDefined();
    const back = restoreSource(deleted, "S1");
    expect(back.find((s) => s.id === "S1")?.deletedAt).toBeUndefined();
    expect(pdfRefState({ fileId: "pdf-1" }, files, true)).toBe("ok");
  });
});

describe("removing one PDF", () => {
  const files = [file("pdf-1", "S1")];
  it("counts the evidence that points at that file only", () => {
    const evidence = [ev("S1", "pdf-1"), ev("S1", "pdf-other"), ev("S1")];
    expect(evidenceForPdf(evidence, "pdf-1")).toHaveLength(1);
    expect(removalImpact(files[0], evidence, [src("S1")])).toEqual({ evidence: 1, sourceDeleted: false });
  });
  it("knows when the source is deleted, and says it stays deleted", () => {
    const deleted = softDeleteSource([src("S1")], "S1", 5);
    const impact = removalImpact(files[0], [], deleted);
    expect(impact.sourceDeleted).toBe(true);
    expect(removalSentence(files[0], impact)).toMatch(/stays deleted/);
  });
  it("the confirmation says it is permanent, and what is kept, with the right grammar", () => {
    const one = removalSentence(files[0], { evidence: 1, sourceDeleted: false });
    expect(one).toMatch(/permanently deletes/);
    expect(one).toMatch(/cannot be undone/);
    expect(one).toMatch(/1 evidence record are kept; it will show “PDF removed”/);
    expect(removalSentence(files[0], { evidence: 3, sourceDeleted: false })).toMatch(/3 evidence records are kept; they will show/);
    expect(removalSentence(files[0], { evidence: 0, sourceDeleted: false })).toMatch(/any evidence are kept\.$/);
  });
});

describe("data that nobody owns is reported, never removed on its own", () => {
  it("finds files whose source id matches no record at all, and keeps files of deleted sources out of the list", () => {
    const files = [file("pdf-1", "S1"), file("pdf-2", "S2"), file("pdf-3", "GONE")];
    const sources = softDeleteSource([src("S1"), src("S2")], "S1", 5);
    expect(unattachedFiles(files, sources).map((f) => f.id)).toEqual(["pdf-3"]);
  });
  it("finds bytes or text without a file record", () => {
    expect(leftoverIds({ files: ["a"], bytes: ["a", "b"], text: ["a", "c", "b"] }).sort()).toEqual(["b", "c"]);
    expect(leftoverIds({ files: ["a"], bytes: ["a"], text: ["a"] })).toEqual([]);
  });
  it("totals", () => expect(totalsOf([file("a", "S1", 10), file("b", "S1", 5)])).toEqual({ count: 2, bytes: 15 }));

  it("asking the store to remove leftovers never touches a file that has a record (real leftovers are exercised in the browser suite)", async () => {
    const store = createMemoryStore();
    await store.putFile(file("pdf-keep", "S1"), new ArrayBuffer(4));
    await store.putPages("pdf-keep", ["text"]);
    await store.deleteLeftovers(["pdf-keep"]);
    expect(await store.getBytes("pdf-keep")).toBeDefined();
    expect(await store.getPages("pdf-keep")).toEqual(["text"]);
    expect((await store.listKeys()).files).toContain("pdf-keep");
  });
});
