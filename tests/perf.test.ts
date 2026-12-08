import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reconcileAttachments } from "../lib/attachments";
import { citedSourceIds } from "../lib/citations";
import { loadState, saveState } from "../lib/storage";
import { matchesQuery } from "../lib/source-search";
import { createSource, findDuplicates } from "../lib/sources";
import { makeAttachments, makeLibrary, makeProjects } from "./fixtures";

/**
 * Timings for the pure data layer on realistic large libraries. Thresholds are deliberately generous
 * (they exist to catch an accidental O(n^2), not to benchmark); the measured numbers are printed.
 */
const SIZES = [1000, 5000];
const rows: string[] = [];
const time = <T,>(label: string, n: number, fn: () => T): T => {
  const t0 = performance.now();
  const out = fn();
  const ms = performance.now() - t0;
  rows.push(`${String(n).padStart(5)} sources | ${label.padEnd(46)} | ${ms.toFixed(1).padStart(8)} ms`);
  return out;
};

class MemoryStorage {
  data = new Map<string, string>();
  getItem = (k: string) => this.data.get(k) ?? null;
  setItem = (k: string, v: string) => void this.data.set(k, v);
}
let store: MemoryStorage;
beforeEach(() => { store = new MemoryStorage(); vi.stubGlobal("window", { localStorage: store }); });
afterEach(() => vi.unstubAllGlobals());

describe.each(SIZES)("library of %i sources", (n) => {
  const sources = makeLibrary(n);
  const projects = makeProjects(sources, 40, 18);

  it("duplicate detection scales linearly", () => {
    const hit = time("findDuplicates (DOI hit)", n, () => findDuplicates(sources, { title: "x", doi: sources.find((s) => s.doi)!.doi }));
    time("findDuplicates (title + year, miss)", n, () => findDuplicates(sources, { title: "Nothing like it", year: 2001 }));
    expect(hit.length).toBeGreaterThan(0);
    const ms = (() => { const t = performance.now(); for (let i = 0; i < 50; i++) findDuplicates(sources, { title: `typing ${i}`, year: 2010 }); return (performance.now() - t) / 50; })();
    rows.push(`${String(n).padStart(5)} sources | findDuplicates per keystroke (avg of 50)            | ${ms.toFixed(2).padStart(8)} ms`);
    expect(ms).toBeLessThan(50);
  });

  it("search filters quickly, cold and warm", () => {
    const cold = time("search, cold (builds haystacks)", n, () => sources.filter((s) => matchesQuery(s, "attention vaswani 2017")));
    const warm = time("search, warm (cached haystacks)", n, () => sources.filter((s) => matchesQuery(s, "graph hinton")));
    expect(cold).toBeDefined(); expect(warm).toBeDefined();
    const t = performance.now(); for (let i = 0; i < 20; i++) sources.filter((s) => matchesQuery(s, `bayesian ${i}`)); const per = (performance.now() - t) / 20;
    expect(per).toBeLessThan(40);
  });

  it("creating a source is O(n) in the library size", () => {
    const r = time("createSource", n, () => createSource(sources, { title: "New one", year: 2020 }, Date.now()));
    expect(r.ok).toBe(true);
  });

  it("extracting citations and reconciling attachments across 40 documents", () => {
    time("citedSourceIds, one document", n, () => citedSourceIds(projects[0].documents[0].content));
    const rec = time("reconcileAttachments, 40 docs x 18 cites", n, () => reconcileAttachments([], projects, sources, 1));
    expect(rec.length).toBeGreaterThan(0);
  });

  it("saves and loads the whole payload", () => {
    const attachments = makeAttachments(projects, sources);
    const ok = time("saveState (stringify + write)", n, () => saveState({ projects, sources, attachments, activeDocId: "doc-0", activeProjectId: "big" }));
    expect(ok).toBe(true);
    const bytes = store.getItem("scholara:v1")!.length;
    rows.push(`${String(n).padStart(5)} sources | payload size                                    | ${(bytes / 1024 / 1024).toFixed(2).padStart(8)} MB (chars)`);
    const loaded = time("loadState (parse + validate + reconcile)", n, () => loadState());
    expect(loaded?.sources.length).toBe(n);
    expect(loaded?.attachments.length).toBe(attachments.length);
  });
});

describe("report", () => {
  it("prints the timing table", () => {
    process.stderr.write("\n" + rows.join("\n") + "\n");
    expect(rows.length).toBeGreaterThan(0);
  });
});
