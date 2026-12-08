import { describe, expect, it } from "vitest";
import { createScanSearcher } from "../lib/pdf-global-search";
import { searchMemory } from "../lib/research-search";
import { makeLibrary, rng } from "./fixtures";
import type { Evidence, PdfFile } from "../lib/types";

/**
 * Timings for the unified research search on large libraries. Thresholds are generous (they catch an accidental O(n^2)
 * or a cache that does not work, not benchmark); the measured numbers are printed for the completion report.
 */
const rows: string[] = [];
const time = async <T,>(label: string, fn: () => T | Promise<T>): Promise<T> => {
  const t0 = performance.now();
  const out = await fn();
  rows.push(`${label.padEnd(60)} | ${(performance.now() - t0).toFixed(1).padStart(8)} ms`);
  return out;
};

const WORDS = "the study examines sleep memory consolidation under distribution shift comparing strong baselines on benchmarks reporting ablations that isolate each component of attention retrieval".split(" ");
const text = (r: () => number, n: number) => Array.from({ length: n }, () => WORDS[Math.floor(r() * WORDS.length)]).join(" ");

describe("in-memory kinds: 5,000 evidence records and 5,000 sources", () => {
  const sources = makeLibrary(5000);
  const r = rng(7);
  const evidence: Evidence[] = Array.from({ length: 5000 }, (_, i) => ({
    id: `ev-${i}`, sourceId: sources[i % sources.length].id, type: "quotation", excerpt: text(r, 100), notes: text(r, 30), tags: [], origin: "manual", createdAt: i, updatedAt: i,
  }));
  it("searches cold and warm well within an interactive budget", async () => {
    const cold = await time("memory search, cold (folds every record)", () => searchMemory(evidence, { query: "memory consolidation", sources, includeDeleted: false }));
    const warm = await time("memory search, warm (same records)", () => searchMemory(evidence, { query: "sleep memory", sources, includeDeleted: false }));
    const edited = evidence.map((e, i) => (i === 10 ? { ...e, notes: "edited note" } : e));
    await time("memory search after one record was edited", () => searchMemory(edited, { query: "sleep memory", sources, includeDeleted: false }));
    expect(cold.excerpts.length).toBeGreaterThan(0);
    expect(warm.notes.length).toBeGreaterThan(0);
    const t0 = performance.now();
    searchMemory(evidence, { query: "ablations isolate", sources, includeDeleted: true });
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe("PDF text: 100 PDFs of 200 pages (~30 M characters)", () => {
  const r = rng(3);
  const pages = new Map<string, string[]>();
  const files: PdfFile[] = Array.from({ length: 100 }, (_, i) => {
    const id = `pdf-${i}`;
    pages.set(id, Array.from({ length: 200 }, () => text(r, 220)));
    return { id, sourceId: "S1", filename: `${id}.pdf`, size: 1, hash: id, pageCount: 200, importedAt: 1, extraction: { status: "done", updatedAt: 1 } };
  });
  const sources = [{ id: "S1", title: "One" }];
  it("a live-update rescan reads nothing and is far faster than the first scan", async () => {
    let reads = 0;
    const s = createScanSearcher(async (id) => { reads++; return pages.get(id); }, { yieldToUi: async () => {} });
    const req = { query: "memory consolidation", files, sources, includeDeleted: false, maxHits: 100_000 };
    const t0 = performance.now();
    const cold = (await time("PDF scan, first search, every file", () => s.search(req)))!;
    const coldMs = performance.now() - t0;
    expect(reads).toBe(100);
    const t1 = performance.now();
    await time("PDF rescan, nothing changed (live update)", () => s.search(req));
    const warmMs = performance.now() - t1;
    expect(reads).toBe(100);
    const changed = files.map((f, i) => (i === 50 ? { ...f, extraction: { ...f.extraction, updatedAt: 2 } } : f));
    await time("PDF rescan, one file re-extracted", () => s.search({ ...req, files: changed }));
    expect(reads).toBe(101);
    expect(cold.hitCount).toBeGreaterThan(0);
    expect(warmMs).toBeLessThan(coldMs / 5);
    expect(coldMs).toBeLessThan(20_000);
  }, 60_000);
});

describe("report", () => {
  it("prints the timing table", () => {
    process.stderr.write("\n" + rows.join("\n") + "\n");
    expect(rows.length).toBeGreaterThan(0);
  });
});
