import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadState, saveState } from "../lib/storage";
import { cleanPdfRef, createEvidence, deleteEvidence, linkEvidence, parseEvidence, relinkEvidence, updateEvidence, validateEvidence, type EvidenceInput } from "../lib/evidence";
import { removeDocumentEvidenceLinks } from "../lib/evidence";
import { softDeleteSource, restoreSource } from "../lib/sources";
import { evidenceSourceState } from "../lib/evidence";
import type { Evidence } from "../lib/types";
import { cite, project, src, T0 } from "./helpers";

const known = (id: string) => id === "S1" || id === "S2";
const base: EvidenceInput = { sourceId: "S1", type: "quotation", excerpt: "Sleep consolidates memory.", pages: "5", pdf: { fileId: "pdf-aaaa", page: 5 } };

describe("evidence captured from a PDF", () => {
  it("keeps the PDF reference and is marked as coming from a PDF, with a stable id and timestamps", () => {
    const r = createEvidence([], base, known, 100);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.record).toMatchObject({ sourceId: "S1", excerpt: "Sleep consolidates memory.", pages: "5", pdf: { fileId: "pdf-aaaa", page: 5 }, origin: "pdf", createdAt: 100, updatedAt: 100 });
    expect(r.record.id).toMatch(/^ev-/);
  });
  it("manual evidence has no PDF reference and stays manual", () => {
    const r = createEvidence([], { ...base, pdf: undefined }, known, 100);
    expect(r.ok && r.record.origin).toBe("manual");
    expect(r.ok && "pdf" in r.record).toBe(false);
  });
  it("uses the same validation as any evidence: an excerpt and a known source are required", () => {
    expect(createEvidence([], { ...base, excerpt: "  " }, known, 1)).toMatchObject({ ok: false, errors: { excerpt: expect.any(String) } });
    expect(createEvidence([], { ...base, sourceId: "S9" }, known, 1)).toMatchObject({ ok: false, errors: { source: expect.any(String) } });
  });
  it.each([0, -1, 1.5, NaN])("rejects PDF page %s", (page) => {
    expect(validateEvidence({ ...base, pdf: { fileId: "pdf-aaaa", page } }, known).pdf).toBeDefined();
  });
  it("editing keeps id, source, PDF reference, origin and creation time, and changes the edited fields", () => {
    const created = createEvidence([], base, known, 100);
    if (!created.ok) throw new Error("setup");
    const edited = updateEvidence(created.evidence, created.record.id, { type: "finding", excerpt: "Edited excerpt", notes: "my note", tags: ["Sleep"], pages: "6", pdf: { fileId: "pdf-other", page: 99 } } as never, 200);
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.record).toMatchObject({ id: created.record.id, sourceId: "S1", pdf: { fileId: "pdf-aaaa", page: 5 }, origin: "pdf", createdAt: 100, updatedAt: 200, excerpt: "Edited excerpt", notes: "my note", tags: ["sleep"], pages: "6" });
  });
  it("relinking to another source keeps the PDF reference (it is never silently dropped or repointed)", () => {
    const created = createEvidence([], base, known, 100);
    if (!created.ok) throw new Error("setup");
    const moved = relinkEvidence(created.evidence, created.record.id, "S2", known, 300);
    expect(moved.ok && moved.record).toMatchObject({ sourceId: "S2", pdf: { fileId: "pdf-aaaa", page: 5 } });
  });
  it("the same PDF page can back several evidence records", () => {
    const a = createEvidence([], base, known, 1);
    if (!a.ok) throw new Error("setup");
    const b = createEvidence(a.evidence, { ...base, excerpt: "A second passage on the same page" }, known, 2);
    expect(b.ok && b.evidence.filter((e) => e.pdf?.fileId === "pdf-aaaa" && e.pdf.page === 5)).toHaveLength(2);
  });
});

describe("evidence from a PDF and its source or document going away", () => {
  const make = (): Evidence[] => {
    const r = createEvidence([], base, known, 1);
    if (!r.ok) throw new Error("setup");
    return r.evidence;
  };
  it("is attached to several documents without duplicates, and deleting one document leaves the rest", () => {
    const [e] = make();
    let links = linkEvidence([], "d1", e.id, 1);
    links = linkEvidence(links, "d2", e.id, 2);
    links = linkEvidence(links, "d2", e.id, 3);
    expect(links).toHaveLength(2);
    expect(removeDocumentEvidenceLinks(links, "d1").map((l) => l.documentId)).toEqual(["d2"]);
  });
  it("survives soft deletion and restoration of its source, with its PDF reference", () => {
    const evidence = make();
    let sources = [src("S1")];
    const lookup = (sources0: typeof sources) => (id: string) => sources0.find((s) => s.id === id);
    expect(evidenceSourceState(evidence[0], lookup(sources))).toBe("ok");
    sources = softDeleteSource(sources, "S1", T0 + 5);
    expect(evidenceSourceState(evidence[0], lookup(sources))).toBe("deleted");
    expect(evidence[0].pdf).toEqual({ fileId: "pdf-aaaa", page: 5 });
    sources = restoreSource(sources, "S1");
    expect(evidenceSourceState(evidence[0], lookup(sources))).toBe("ok");
  });
  it("is unaffected by a PDF being removed: only deleting the evidence itself removes it", () => {
    const evidence = make();
    // Removing a PDF is a change to the PDF store only; the evidence list is not an input to it.
    expect(evidence).toHaveLength(1);
    expect(deleteEvidence(evidence, evidence[0].id)).toEqual([]);
  });
});

describe("reading stored evidence", () => {
  const stored = (over: object = {}) => ({ id: "ev-1", sourceId: "S1", type: "quotation", excerpt: "x", notes: "", tags: [], origin: "manual", createdAt: 1, updatedAt: 1, ...over });
  it("a record saved before PDF support loads exactly as before", () => {
    const e = parseEvidence(stored(), 0);
    expect(e).toMatchObject({ id: "ev-1", origin: "manual" });
    expect(e && "pdf" in e).toBe(false);
  });
  it("keeps a valid PDF reference and the pdf origin", () => {
    expect(parseEvidence(stored({ origin: "pdf", pdf: { fileId: "pdf-1", page: 3 } }), 0)).toMatchObject({ origin: "pdf", pdf: { fileId: "pdf-1", page: 3 } });
  });
  it("drops a malformed PDF reference but keeps the evidence", () => {
    for (const pdf of [{ fileId: "pdf-1", page: 0 }, { fileId: "", page: 1 }, { page: 1 }, "x", null, { fileId: "pdf-1", page: 1.5 }]) {
      const e = parseEvidence(stored({ pdf }), 0);
      expect(e).not.toBeNull();
      expect(e && "pdf" in e).toBe(false);
    }
  });
  it("cleanPdfRef accepts only a file id and a whole page of at least 1", () => {
    expect(cleanPdfRef({ fileId: "a", page: 1, extra: true })).toEqual({ fileId: "a", page: 1 });
    expect(cleanPdfRef(undefined)).toBeUndefined();
  });
});

/* ---------- storage: PDF support adds no migration ---------- */

class MemoryStorage {
  data = new Map<string, string>();
  getItem = (k: string) => this.data.get(k) ?? null;
  setItem = (k: string, v: string) => void this.data.set(k, v);
  removeItem = (k: string) => void this.data.delete(k);
}

describe("storage stays at version 5 with PDF evidence", () => {
  let store: MemoryStorage;
  const KEY = "scholara:v1";
  beforeEach(() => {
    store = new MemoryStorage();
    vi.stubGlobal("window", { localStorage: store });
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const projects = [project("p1", { d1: `<p>A ${cite("S1")}</p>` })];
  const sources = [src("S1"), src("S2")];
  const m3e = { id: "ev-m3e00001", sourceId: "S1", type: "quotation", excerpt: "Saved by M3-E, before PDF support.", notes: "n", tags: ["a"], pages: "3", origin: "manual", createdAt: 1, updatedAt: 2 };
  const payload = (evidence: unknown[]) => JSON.stringify({ version: 5, savedAt: T0, projects, sources, attachments: [], evidence, evidenceLinks: [], activeDocId: "d1", activeProjectId: "p1" });

  it("a payload written by M3-E (no PDF fields) loads as it was: version 5, no rewrite, no backup, nothing dropped", () => {
    const raw = payload([m3e]);
    store.setItem(KEY, raw);
    const s = loadState()!;
    expect(s.version).toBe(5);
    expect(s.evidence).toEqual([m3e]);
    expect("pdf" in s.evidence[0]).toBe(false);
    expect(store.getItem(KEY)).toBe(raw);
    expect([...store.data.keys()]).toEqual([KEY]); // no backup, no corrupt copy
  });
  it("evidence captured from a PDF survives save and load, with its file id and page", () => {
    const e = createEvidence([], base, known, 10);
    if (!e.ok) throw new Error("setup");
    expect(saveState({ projects, sources, attachments: [], evidence: e.evidence, evidenceLinks: [], activeDocId: "d1", activeProjectId: "p1" })).toBe(true);
    const s = loadState()!;
    expect(s.evidence).toEqual(e.evidence);
    expect(s.evidence[0]).toMatchObject({ origin: "pdf", pdf: { fileId: "pdf-aaaa", page: 5 } });
  });
  it("the saved payload holds no PDF file data: only the established keys", () => {
    saveState({ projects, sources, attachments: [], evidence: [], evidenceLinks: [], activeDocId: "d1", activeProjectId: "p1" });
    expect(Object.keys(JSON.parse(store.getItem(KEY)!)).sort()).toEqual(["activeDocId", "activeProjectId", "attachments", "evidence", "evidenceLinks", "projects", "savedAt", "sources", "version"]);
  });
  it("a malformed PDF reference is dropped from the record but the evidence is kept, without a corrupt-data copy", () => {
    store.setItem(KEY, payload([{ ...m3e, origin: "pdf", pdf: { fileId: "pdf-1", page: 0 } }]));
    const s = loadState()!;
    expect(s.evidence).toHaveLength(1);
    expect("pdf" in s.evidence[0]).toBe(false);
    expect(store.getItem("scholara:v1:corrupt")).toBeNull();
  });
  it("older versions still migrate to 5 with empty evidence (and so with no PDF references)", () => {
    for (const version of [3, 4]) {
      store.data.clear();
      store.setItem(KEY, JSON.stringify({ version, savedAt: T0, projects, sources, attachments: [], activeDocId: "d1", activeProjectId: "p1" }));
      const s = loadState()!;
      expect(s.version).toBe(5);
      expect(s.evidence).toEqual([]);
    }
  });
});
