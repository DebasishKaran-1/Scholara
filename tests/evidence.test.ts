import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BLOCK_QUOTE_WORDS, createEvidence, deleteEvidence, documentsForEvidence, evidenceForDocument, evidenceSourceState, isEvidenceLinked, linkEvidence, normaliseTags,
  parseEvidence, parseTagText, planInsertion, queryEvidence, reconcileEvidenceLinks, relinkEvidence, removeDocumentEvidenceLinks, removeEvidenceLinks, sourceCounts, tagCounts,
  unlinkEvidence, updateEvidence, validateEvidence, type EvidenceInput,
} from "../lib/evidence";
import { emptyEvidenceForm, evidenceInputFromForm, formFromEvidence, isEvidenceFormDirty } from "../lib/evidence-form";
import { softDeleteSource, restoreSource } from "../lib/sources";
import { loadState, saveState } from "../lib/storage";
import type { DocumentEvidence, Evidence } from "../lib/types";
import { cite, project, src, T0 } from "./helpers";

const known = (...ids: string[]) => (id: string) => ids.includes(id);
const base = (over: Partial<EvidenceInput> = {}): EvidenceInput => ({ sourceId: "S1", type: "quotation", excerpt: "Memory is reconstructive.", ...over });
const make = (list: Evidence[], over: Partial<EvidenceInput> = {}, now = T0) => {
  const r = createEvidence(list, base(over), known("S1", "S2", "S3"), now);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r;
};
const ids = (list: Evidence[]) => list.map((e) => e.id);

describe("creating evidence", () => {
  it("creates a record with a stable ev- id, timestamps and the source id", () => {
    const { record, evidence } = make([]);
    expect(record.id).toMatch(/^ev-[a-z0-9]+$/);
    expect(record).toMatchObject({ sourceId: "S1", type: "quotation", excerpt: "Memory is reconstructive.", notes: "", tags: [], origin: "manual", createdAt: T0, updatedAt: T0 });
    expect(evidence).toEqual([record]);
  });
  it("does not mutate the list it was given", () => {
    const list: Evidence[] = [];
    make(list);
    expect(list).toEqual([]);
  });
  it("several records can come from one source, each with its own id", () => {
    let list: Evidence[] = [];
    for (const t of ["one", "two", "three"]) list = make(list, { excerpt: t }).evidence;
    expect(list).toHaveLength(3);
    expect(new Set(ids(list)).size).toBe(3);
    expect(list.every((e) => e.sourceId === "S1")).toBe(true);
  });
  it("keeps the excerpt (line breaks included) apart from the notes", () => {
    const { record } = make([], { excerpt: "Line one\n\nLine three  ", notes: "My view:\n- point" });
    expect(record.excerpt).toBe("Line one\n\nLine three");
    expect(record.notes).toBe("My view:\n- point");
  });
  it("optional fields may be blank: pages, section and location are simply absent", () => {
    const { record } = make([], { pages: " ", section: "", location: undefined });
    expect(record.pages).toBeUndefined();
    expect(record.section).toBeUndefined();
    expect(record.location).toBeUndefined();
  });
  it("normalises tags: lower case, trimmed, no #, no repeats", () => {
    expect(make([], { tags: [" Memory ", "#memory", "Sleep  Study", ""] }).record.tags).toEqual(["memory", "sleep study"]);
    expect(parseTagText("a, B; c\nA")).toEqual(["a", "b", "c"]);
    expect(normaliseTags(undefined)).toEqual([]);
  });
});

describe("validation", () => {
  const v = (over: Partial<EvidenceInput>, src_ = known("S1")) => validateEvidence(base(over), src_);
  it("a source is required and must exist", () => {
    expect(v({ sourceId: "" }).source).toMatch(/Choose the source/);
    expect(v({ sourceId: "ghost" }).source).toMatch(/not in your library/);
  });
  it("the excerpt is required, with a message that fits the type", () => {
    expect(v({ excerpt: "  \n " }).excerpt).toMatch(/Enter the excerpt/);
    expect(v({ excerpt: "", type: "note" }).excerpt).toBe("Write the note.");
  });
  it("rejects an unknown type", () => expect(v({ type: "gossip" as never }).type).toBeDefined());
  it("pages: numbers, ranges, roman numerals and article numbers are fine; sentences are not", () => {
    for (const ok of ["12", "12-14", "12 – 14", "xii", "e12345", "S5"]) expect(v({ pages: ok }).pages, ok).toBeUndefined();
    expect(v({ pages: "see the chapter about sleep" }).pages).toMatch(/12-14/);
  });
  it("limits on length and on the number of tags", () => {
    expect(v({ excerpt: "x".repeat(20001) }).excerpt).toBeDefined();
    expect(v({ notes: "x".repeat(20001) }).notes).toBeDefined();
    expect(v({ section: "x".repeat(301) }).section).toBeDefined();
    expect(v({ tags: ["x".repeat(41)] }).tags).toBeDefined();
    expect(v({ tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }).tags).toMatch(/at most 20/);
  });
  it("create refuses invalid input and returns every error at once", () => {
    const r = createEvidence([], { sourceId: "", type: "quotation", excerpt: "" }, known(), T0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["excerpt", "source"]);
  });
});

describe("editing evidence", () => {
  it("keeps id, source, origin and created time; changes content and updatedAt", () => {
    const { record, evidence } = make([], { tags: ["a"] });
    const r = updateEvidence(evidence, record.id, { type: "finding", excerpt: "New text", notes: "n", pages: "4", tags: ["b"] }, T0 + 5);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.record).toMatchObject({ id: record.id, sourceId: "S1", origin: "manual", createdAt: T0, updatedAt: T0 + 5, type: "finding", excerpt: "New text", notes: "n", pages: "4", tags: ["b"] });
  });
  it("an edit can never change the source (the input has no source)", () => {
    const { record, evidence } = make([]);
    const sneaky = { type: "note", excerpt: "x", sourceId: "S2" } as never;
    const r = updateEvidence(evidence, record.id, sneaky, T0 + 1);
    expect(r.ok && r.record.sourceId).toBe("S1");
  });
  it("works while the source is deleted or missing", () => {
    const { record, evidence } = make([], { sourceId: "S3" });
    const r = updateEvidence(evidence, record.id, { type: "note", excerpt: "still editable" }, T0 + 1);
    expect(r.ok).toBe(true);
  });
  it("invalid edits change nothing", () => {
    const { record, evidence } = make([]);
    const r = updateEvidence(evidence, record.id, { type: "note", excerpt: " " }, T0 + 1);
    expect(r.ok).toBe(false);
    expect(evidence[0].excerpt).toBe("Memory is reconstructive.");
  });
  it("editing an unknown id fails cleanly", () => expect(updateEvidence([], "ev-nope", { type: "note", excerpt: "x" }, T0).ok).toBe(false));
  it("only the edited record changes", () => {
    const a = make([], { excerpt: "A" });
    const b = make(a.evidence, { excerpt: "B" });
    const r = updateEvidence(b.evidence, a.record.id, { type: "quotation", excerpt: "A2" }, T0 + 1);
    expect(r.ok && r.evidence.map((e) => e.excerpt)).toEqual(["A2", "B"]);
  });
});

describe("relinking is explicit", () => {
  it("moves the record to another existing source and keeps everything else", () => {
    const { record, evidence } = make([], { notes: "keep", tags: ["x"] });
    const r = relinkEvidence(evidence, record.id, "S2", known("S1", "S2"), T0 + 9);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.record).toMatchObject({ id: record.id, sourceId: "S2", notes: "keep", tags: ["x"], excerpt: record.excerpt, createdAt: T0, updatedAt: T0 + 9 });
  });
  it("refuses a target that does not exist, and returns the same list for the same source", () => {
    const { record, evidence } = make([]);
    expect(relinkEvidence(evidence, record.id, "ghost", known("S1"), T0).ok).toBe(false);
    const same = relinkEvidence(evidence, record.id, "S1", known("S1"), T0 + 1);
    expect(same.ok && same.evidence).toBe(evidence);
  });
});

describe("deleting evidence", () => {
  it("removes only that record", () => {
    const a = make([], { excerpt: "A" });
    const b = make(a.evidence, { excerpt: "B" });
    expect(ids(deleteEvidence(b.evidence, a.record.id))).toEqual([b.record.id]);
  });
  it("an unknown id returns the same array", () => {
    const { evidence } = make([]);
    expect(deleteEvidence(evidence, "ev-nope")).toBe(evidence);
  });
});

describe("source state: deleted and missing sources keep their evidence", () => {
  const s1 = src("S1");
  it("ok, deleted, missing", () => {
    const [gone] = softDeleteSource([s1], "S1", 9);
    const e = make([]).record;
    expect(evidenceSourceState(e, (id) => (id === "S1" ? s1 : undefined))).toBe("ok");
    expect(evidenceSourceState(e, (id) => (id === "S1" ? gone : undefined))).toBe("deleted");
    expect(evidenceSourceState(e, () => undefined)).toBe("missing");
  });
  it("restoring the source brings the state back to ok with no other change (the link is the id)", () => {
    const e = make([]).record;
    const deleted = softDeleteSource([s1], "S1", 9);
    const restored = restoreSource(deleted, "S1");
    expect(evidenceSourceState(e, (id) => restored.find((s) => s.id === id))).toBe("ok");
    expect(e.sourceId).toBe("S1");
  });
});

describe("document links", () => {
  const T = T0;
  it("links, repeats are ignored, and one evidence record can serve several documents", () => {
    let l: DocumentEvidence[] = [];
    l = linkEvidence(l, "d1", "ev-1", T);
    const again = linkEvidence(l, "d1", "ev-1", T + 1);
    expect(again).toBe(l);
    l = linkEvidence(l, "d2", "ev-1", T + 2);
    expect(documentsForEvidence(l, "ev-1")).toEqual(["d1", "d2"]);
    expect(l).toHaveLength(2);
  });
  it("unlinking removes only the link", () => {
    let l = linkEvidence(linkEvidence([], "d1", "ev-1", T), "d2", "ev-1", T);
    const e = make([]);
    l = unlinkEvidence(l, "d1", "ev-1");
    expect(isEvidenceLinked(l, "d1", "ev-1")).toBe(false);
    expect(isEvidenceLinked(l, "d2", "ev-1")).toBe(true);
    expect(e.evidence).toHaveLength(1);
    expect(unlinkEvidence(l, "d1", "ev-1")).toBe(l);
  });
  it("deleting a document drops its links, not the evidence", () => {
    const { record, evidence } = make([]);
    const l = linkEvidence(linkEvidence([], "d1", record.id, T), "d2", record.id, T);
    const after = removeDocumentEvidenceLinks(l, "d1");
    expect(after.map((x) => x.documentId)).toEqual(["d2"]);
    expect(evidence).toHaveLength(1);
  });
  it("deleting evidence drops its links in every document", () => {
    const l = linkEvidence(linkEvidence(linkEvidence([], "d1", "ev-1", T), "d2", "ev-1", T), "d1", "ev-2", T);
    expect(removeEvidenceLinks(l, "ev-1").map((x) => `${x.documentId}:${x.evidenceId}`)).toEqual(["d1:ev-2"]);
  });
  it("evidenceForDocument lists in the order attached and ignores dangling links", () => {
    const a = make([], { excerpt: "A" });
    const b = make(a.evidence, { excerpt: "B" });
    let l = linkEvidence([], "d1", b.record.id, T);
    l = linkEvidence(l, "d1", a.record.id, T + 1);
    l = linkEvidence(l, "d1", "ev-ghost", T + 2);
    expect(evidenceForDocument(b.evidence, l, "d1").map((e) => e.excerpt)).toEqual(["B", "A"]);
  });
  it("reconcile drops links to missing documents or evidence and repeats, but never evidence", () => {
    const { record, evidence } = make([]);
    const projects = [project("p", { d1: "<p/>" })];
    const links: DocumentEvidence[] = [
      { documentId: "d1", evidenceId: record.id, addedAt: 1 },
      { documentId: "d1", evidenceId: record.id, addedAt: 2 },
      { documentId: "gone", evidenceId: record.id, addedAt: 3 },
      { documentId: "d1", evidenceId: "ev-ghost", addedAt: 4 },
    ];
    const out = reconcileEvidenceLinks(links, projects, evidence);
    expect(out).toEqual([links[0]]);
    expect(evidence).toHaveLength(1);
    const clean = [links[0]];
    expect(reconcileEvidenceLinks(clean, projects, evidence)).toBe(clean);
  });
});

describe("search and filters", () => {
  const set = () => {
    let list: Evidence[] = [];
    const add = (over: Partial<EvidenceInput>, now: number) => { list = make(list, over, now).evidence; };
    add({ excerpt: "Sleep consolidates declarative memory.", notes: "Supports my hypothesis", type: "finding", sourceId: "S1", tags: ["sleep", "memory"] }, 1000);
    add({ excerpt: "Effect size d = 0.8 across 30 studies", type: "statistic", sourceId: "S2", tags: ["meta-analysis"], section: "Results" }, 2000);
    add({ excerpt: "“Memory is a river”", type: "quotation", sourceId: "S1", notes: "Café metaphor", tags: ["memory"], pages: "7" }, 3000);
    add({ excerpt: "Remember to check the appendix", type: "note", sourceId: "S3" }, 4000);
    return list;
  };
  const q = (over: Parameters<typeof queryEvidence>[2], links: DocumentEvidence[] = []) => queryEvidence(set(), links, over).map((e) => e.excerpt.slice(0, 12));

  it("content search is case, accent and punctuation insensitive and needs every term", () => {
    expect(q({ text: "MEMORY" })).toEqual(["“Memory is a", "Sleep consol"]);
    expect(q({ text: "sleep memory" })).toEqual(["Sleep consol"]);
    expect(q({ text: "memory sleep appendix" })).toEqual([]);
    expect(q({ text: "d = 0.8" })).toEqual(["Effect size "]);
  });
  it("searches notes, section and tags too", () => {
    expect(q({ text: "hypothesis" })).toEqual(["Sleep consol"]);
    expect(q({ text: "cafe" })).toEqual(["“Memory is a"]);
    expect(q({ text: "results" })).toEqual(["Effect size "]);
    expect(q({ text: "meta analysis" })).toEqual(["Effect size "]);
  });
  it("blank search returns everything", () => expect(q({ text: "  " })).toHaveLength(4));
  it("filters by type, source and tag, alone and together", () => {
    expect(q({ type: "finding" })).toEqual(["Sleep consol"]);
    expect(q({ sourceId: "S1" })).toEqual(["“Memory is a", "Sleep consol"]);
    expect(q({ tag: "memory" })).toEqual(["“Memory is a", "Sleep consol"]);
    expect(q({ sourceId: "S1", type: "quotation" })).toEqual(["“Memory is a"]);
    expect(q({ sourceId: "S1", type: "quotation", tag: "sleep" })).toEqual([]);
    expect(q({ type: "all", sourceId: "all", tag: "all" })).toHaveLength(4);
  });
  it("filters to one document through the links", () => {
    const list = set();
    const links = linkEvidence(linkEvidence([], "d1", list[0].id, 1), "d1", list[3].id, 2);
    expect(queryEvidence(list, links, { documentId: "d1" }).map((e) => e.id).sort()).toEqual([list[0].id, list[3].id].sort());
    expect(queryEvidence(list, links, { documentId: "d2" })).toEqual([]);
    expect(queryEvidence(list, links, { documentId: "d1", text: "appendix" })).toHaveLength(1);
  });
  it("sorts by created or updated time, either way, stably", () => {
    const list = set();
    expect(queryEvidence(list, [], { sort: "created-desc" }).map((e) => e.createdAt)).toEqual([4000, 3000, 2000, 1000]);
    expect(queryEvidence(list, [], { sort: "created-asc" }).map((e) => e.createdAt)).toEqual([1000, 2000, 3000, 4000]);
    const edited = updateEvidence(list, list[0].id, { type: "finding", excerpt: "Sleep consolidates declarative memory." }, 9000);
    if (!edited.ok) throw new Error("edit");
    expect(queryEvidence(edited.evidence, [], { sort: "updated-desc" })[0].id).toBe(list[0].id);
    expect(queryEvidence(edited.evidence, [], { sort: "updated-asc" })[3].id).toBe(list[0].id);
  });
  it("counts tags and sources for the filter menus", () => {
    const list = set();
    expect(tagCounts(list)[0]).toEqual({ tag: "memory", count: 2 });
    expect(sourceCounts(list)).toEqual([{ sourceId: "S1", count: 2 }, { sourceId: "S2", count: 1 }, { sourceId: "S3", count: 1 }]);
  });
});

describe("reading stored records", () => {
  const raw = { id: "ev-1", sourceId: "S1", type: "finding", excerpt: " Text ", notes: "n", tags: ["A", "a"], createdAt: 5, updatedAt: 6 };
  it("accepts a good record and normalises it", () => {
    expect(parseEvidence(raw, 1)).toMatchObject({ id: "ev-1", sourceId: "S1", excerpt: "Text", tags: ["a"], origin: "manual", createdAt: 5, updatedAt: 6 });
  });
  it("keeps a record whose source does not exist (that is the missing state)", () => expect(parseEvidence({ ...raw, sourceId: "gone" }, 1)?.sourceId).toBe("gone"));
  it("fills missing timestamps and optional fields", () => {
    const r = parseEvidence({ id: "e", sourceId: "S1", type: "note", excerpt: "x" }, 77)!;
    expect(r).toMatchObject({ createdAt: 77, updatedAt: 77, notes: "", tags: [] });
  });
  it.each([
    ["not an object", 5], ["no id", { ...raw, id: "" }], ["no source", { ...raw, sourceId: "" }], ["blank excerpt", { ...raw, excerpt: "  " }], ["bad type", { ...raw, type: "x" }],
  ])("rejects %s", (_n, v) => expect(parseEvidence(v, 1)).toBeNull());
});

describe("planning an insertion", () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(" ");
  it("a short quotation is inline, in curly quotes", () => expect(planInsertion({ type: "quotation", excerpt: "Hello world" })).toEqual({ kind: "inline", lines: ["“Hello world”"] }));
  it("existing quotation marks are not doubled", () => {
    expect(planInsertion({ type: "quotation", excerpt: "“Hello world”" }).lines).toEqual(["“Hello world”"]);
    expect(planInsertion({ type: "quotation", excerpt: '"Hello world"' }).lines).toEqual(["“Hello world”"]);
  });
  it(`${BLOCK_QUOTE_WORDS} words or more is a block quotation without quotation marks`, () => {
    expect(planInsertion({ type: "quotation", excerpt: words(BLOCK_QUOTE_WORDS - 1) }).kind).toBe("inline");
    const p = planInsertion({ type: "quotation", excerpt: words(BLOCK_QUOTE_WORDS) });
    expect(p.kind).toBe("block");
    expect(p.lines[0].startsWith("“")).toBe(false);
  });
  it("other types are inserted as written, with line breaks kept", () => {
    expect(planInsertion({ type: "paraphrase", excerpt: "a\nb" })).toEqual({ kind: "inline", lines: ["a", "b"] });
    expect(planInsertion({ type: "note", excerpt: "n" })).toEqual({ kind: "inline", lines: ["n"] });
    expect(planInsertion({ type: "statistic", excerpt: words(80) }).kind).toBe("inline");
  });
});

describe("the evidence form", () => {
  it("round-trips a record and detects unsaved changes", () => {
    const { record } = make([], { notes: "n", tags: ["a", "b"], pages: "3" });
    const a = formFromEvidence(record);
    expect(isEvidenceFormDirty(a, formFromEvidence(record))).toBe(false);
    expect(isEvidenceFormDirty(a, { ...a, notes: "n " })).toBe(true);
    expect(evidenceInputFromForm(a)).toMatchObject({ sourceId: "S1", excerpt: record.excerpt, notes: "n", pages: "3", tags: ["a", "b"] });
    expect(isEvidenceFormDirty(emptyEvidenceForm(), emptyEvidenceForm())).toBe(false);
  });
});

/* ---------- storage ---------- */

class MemoryStorage {
  data = new Map<string, string>();
  getItem = (k: string) => this.data.get(k) ?? null;
  setItem = (k: string, v: string) => void this.data.set(k, v);
  removeItem = (k: string) => void this.data.delete(k);
}

describe("storage version 5", () => {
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

  const projects = [project("p1", { d1: `<p>A ${cite("S1")}</p>`, d2: "<p>B</p>" })];
  const sources = [src("S1"), src("S2")];
  const state = (extra: object = {}) => ({ version: 5, savedAt: T0, projects, sources, attachments: [], activeDocId: "d1", activeProjectId: "p1", ...extra });

  it("a version 4 payload loads with empty evidence, nothing else changes, and one backup is kept", () => {
    const v4 = JSON.stringify({ ...state(), version: 4 });
    store.setItem(KEY, v4);
    const s = loadState()!;
    expect(s.version).toBe(5);
    expect(s.evidence).toEqual([]);
    expect(s.evidenceLinks).toEqual([]);
    expect(s.sources.map((x) => x.id)).toEqual(["S1", "S2"]);
    expect(s.projects[0].documents.map((d) => d.content)).toEqual(projects[0].documents.map((d) => d.content));
    expect(store.getItem("scholara:backup:pre-v5")).toBe(v4);
    expect(store.getItem(KEY)).toBe(v4); // loading never rewrites
    loadState();
    expect(store.getItem("scholara:backup:pre-v5")).toBe(v4);
  });
  it("evidence and links survive save and load unchanged", () => {
    const { record, evidence } = make([], { notes: "n", tags: ["x"], pages: "4" });
    const links = linkEvidence([], "d1", record.id, T0);
    expect(saveState({ projects, sources, attachments: [], evidence, evidenceLinks: links, activeDocId: "d1", activeProjectId: "p1" })).toBe(true);
    const s = loadState()!;
    expect(s.evidence).toEqual(evidence);
    expect(s.evidenceLinks).toEqual(links);
    const second = loadState()!;
    expect({ ...second, savedAt: 0 }).toEqual({ ...s, savedAt: 0 });
  });
  it("evidence for a source that is not in the library is kept, as missing", () => {
    const e = make([], { sourceId: "S2" }).record;
    store.setItem(KEY, JSON.stringify(state({ sources: [src("S1")], evidence: [e] })));
    const s = loadState()!;
    expect(s.evidence).toHaveLength(1);
    expect(s.evidence[0].sourceId).toBe("S2");
  });
  it("evidence survives a soft-deleted source and its restoration", () => {
    const e = make([], { sourceId: "S1" }).record;
    const deleted = softDeleteSource(sources, "S1", 5);
    store.setItem(KEY, JSON.stringify(state({ sources: deleted, evidence: [e] })));
    const s = loadState()!;
    expect(s.evidence).toEqual([e]);
    expect(evidenceSourceState(s.evidence[0], (id) => s.sources.find((x) => x.id === id))).toBe("deleted");
    const back = restoreSource(s.sources, "S1");
    expect(evidenceSourceState(s.evidence[0], (id) => back.find((x) => x.id === id))).toBe("ok");
  });
  it("unreadable records are dropped and the original is kept; good ones stay", () => {
    const good = make([], {}).record;
    store.setItem(KEY, JSON.stringify(state({ evidence: [good, { id: "bad" }, 7, good] })));
    const s = loadState()!;
    expect(s.evidence).toEqual([good]);
    expect(store.getItem("scholara:v1:corrupt")).not.toBeNull();
  });
  it("links to a deleted document or to unknown evidence are dropped; links to real ones stay", () => {
    const e = make([], {}).record;
    store.setItem(KEY, JSON.stringify(state({ evidence: [e], evidenceLinks: [
      { documentId: "d1", evidenceId: e.id, addedAt: 1 }, { documentId: "d1", evidenceId: e.id, addedAt: 2 },
      { documentId: "zzz", evidenceId: e.id, addedAt: 3 }, { documentId: "d2", evidenceId: "ev-ghost", addedAt: 4 }, { bad: true },
    ] })));
    expect(loadState()!.evidenceLinks).toEqual([{ documentId: "d1", evidenceId: e.id, addedAt: 1 }]);
  });
  it("citations and attachments are unaffected by evidence", () => {
    const e = make([], {}).record;
    store.setItem(KEY, JSON.stringify(state({ evidence: [e] })));
    const s = loadState()!;
    expect(s.attachments.map((a) => `${a.documentId}:${a.sourceId}`)).toEqual(["d1:S1"]);
    expect(s.projects[0].documents[0].content).toContain('data-citation="S1"');
  });
});
