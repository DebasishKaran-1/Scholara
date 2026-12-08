import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadState, saveState } from "../lib/storage";
import { createSource, restoreSource, softDeleteSource, updateSource } from "../lib/sources";
import { INITIAL_ATTACHMENTS, INITIAL_PROJECT, INITIAL_SOURCES } from "../lib/mock-data";
import { cite, project, src, T0 } from "./helpers";

const KEY = "scholara:v1";
const CORRUPT = "scholara:v1:corrupt";
const BACKUP = "scholara:backup:pre-v3";

class MemoryStorage {
  data = new Map<string, string>();
  getItem = (k: string) => this.data.get(k) ?? null;
  setItem = (k: string, v: string) => void this.data.set(k, v);
  removeItem = (k: string) => void this.data.delete(k);
}

let store: MemoryStorage;
beforeEach(() => {
  store = new MemoryStorage();
  vi.stubGlobal("window", { localStorage: store });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const legacySources = [
  { id: "S1", title: "Deep Learning", authors: ["Yann LeCun", "Yoshua Bengio"], year: 2015, venue: "Nature", abstract: "Abs 1.", pages: 9 },
  { id: "S2", title: "Attention Is All You Need", authors: ["Ashish Vaswani"], year: 2017, venue: "Advances in Neural Information Processing Systems", abstract: "Abs 2.", pages: 11 },
  { id: "S5", title: "Added by hand", authors: ["Grace Hopper"], year: 2024, venue: "Manually added", abstract: "No abstract provided." },
];
const lit = `<h1>Lit</h1><p>First ${cite("S1")} and ${cite("S2")}. Again ${cite("S1")}.</p>`;
const intro = `<p>No citations here.</p>`;
const orphan = `<p>An orphan ${cite("S99")} and a real one ${cite("S5")}.</p>`;
const legacyProjects = [
  { id: "p1", name: "Project one", documents: [
    { id: "intro", title: "Intro", content: intro },
    { id: "lit", title: "Literature", content: lit },
  ] },
  { id: "p2", name: "Project two", documents: [{ id: "other", title: "Other", content: orphan }] },
];
const writeV = (version: 1 | 2, extra: object = {}) =>
  store.setItem(KEY, JSON.stringify({ version, savedAt: T0, projects: legacyProjects, sources: legacySources, activeDocId: "lit", ...extra }));

describe("migrating stored data from version 2 (and 1)", () => {
  it.each([1, 2] as const)("loads a version %i payload as version 3", (v) => {
    writeV(v);
    const s = loadState()!;
    expect(s.version).toBe(5);
    expect(s.sources.map((x) => x.id)).toEqual(["S1", "S2", "S5"]);
    expect(s.activeDocId).toBe("lit");
  });

  it("leaves every document's content byte-identical", () => {
    writeV(2);
    const s = loadState()!;
    const content = Object.fromEntries(s.projects.flatMap((p) => p.documents.map((d) => [d.id, d.content])));
    expect(content).toEqual({ intro, lit, other: orphan });
  });

  it("keeps project ids, document ids and titles", () => {
    writeV(2);
    const s = loadState()!;
    expect(s.projects.map((p) => [p.id, p.documents.map((d) => [d.id, d.title, d.projectId])])).toEqual([
      ["p1", [["intro", "Intro", "p1"], ["lit", "Literature", "p1"]]],
      ["p2", [["other", "Other", "p2"]]],
    ]);
  });

  it("keeps source ids so existing citations still resolve to the same records", () => {
    writeV(2);
    const s = loadState()!;
    const byId = Object.fromEntries(s.sources.map((x) => [x.id, x]));
    expect(byId.S1.title).toBe("Deep Learning");
    expect(byId.S2.title).toBe("Attention Is All You Need");
    expect(byId.S5.title).toBe("Added by hand");
  });

  it("converts source fields to the new model", () => {
    writeV(2);
    const [s1, s2, s5] = loadState()!.sources;
    expect(s1).toMatchObject({
      type: "journal-article", containerTitle: "Nature", year: 2015, abstract: "Abs 1.", pageCount: 9,
      authors: [{ given: "Yann", family: "LeCun" }, { given: "Yoshua", family: "Bengio" }],
    });
    expect(s2.type).toBe("conference-paper");
    expect(s5.containerTitle).toBeUndefined();
    expect(s5.abstract).toBeUndefined();
    expect([s1, s2, s5].every((x) => x.createdAt === T0 && x.updatedAt === T0 && x.deletedAt === undefined)).toBe(true);
  });

  it("builds attachments from the citations already in each document", () => {
    writeV(2);
    const rows = loadState()!.attachments.map((a) => `${a.documentId}:${a.sourceId}`).sort();
    expect(rows).toEqual(["lit:S1", "lit:S2", "other:S5"]);
  });

  it("keeps a citation of an unknown source in the text, unattached, so it shows as missing", () => {
    writeV(2);
    const s = loadState()!;
    expect(s.projects[1].documents[0].content).toContain('data-citation="S99"');
    expect(s.attachments.some((a) => a.sourceId === "S99")).toBe(false);
  });

  it("backs up the original payload once and never overwrites it", () => {
    writeV(2);
    const original = store.getItem(KEY)!;
    loadState();
    expect(store.getItem(BACKUP)).toBe(original);
    store.setItem(KEY, JSON.stringify({ ...JSON.parse(original), savedAt: T0 + 1 }));
    loadState();
    expect(store.getItem(BACKUP)).toBe(original);
  });

  it("does not write a corrupt-data backup when nothing was unreadable", () => {
    writeV(2);
    loadState();
    expect(store.getItem(CORRUPT)).toBeNull();
  });

  it("does not modify the stored payload merely by loading it", () => {
    writeV(2);
    const before = store.getItem(KEY);
    loadState();
    expect(store.getItem(KEY)).toBe(before);
  });

  it("is idempotent: migrating, saving, loading again gives identical state", () => {
    writeV(2);
    const first = loadState()!;
    expect(saveState(first)).toBe(true);
    const second = loadState()!;
    expect({ ...second, savedAt: 0 }).toEqual({ ...first, savedAt: 0 });
    expect(JSON.parse(store.getItem(KEY)!).version).toBe(5);
    expect(store.getItem(BACKUP)).not.toBeNull();
  });

  it("works from a version 2 payload with a v1-shaped source list and no activeProjectId", () => {
    writeV(2, { activeProjectId: undefined });
    expect(loadState()!.activeProjectId).toBe("p1");
  });
});

describe("persisting the source library (version 3)", () => {
  const base = () => ({ projects: [project("p", { d1: cite("S1"), d2: "<p></p>" })], activeDocId: "d1" as string | null, activeProjectId: "p" });

  it("persists a newly created source with all its fields across a reload", () => {
    const made = createSource([src("S1")], { type: "book", title: "A Book", authors: [{ given: "A", family: "Z" }, { family: "Y" }], year: 2001, doi: "10.1234/x1", publisher: "P" }, T0 + 10);
    if (!made.ok) throw new Error("create failed");
    saveState({ ...base(), sources: made.sources, attachments: [] });
    const loaded = loadState()!;
    expect(loaded.sources).toEqual(made.sources);
    expect(loaded.sources[1].authors.map((a) => a.family)).toEqual(["Z", "Y"]);
  });

  it("persists an edit, including the updated timestamp", () => {
    const edited = updateSource([src("S1")], "S1", { title: "Renamed", year: 1999 }, T0 + 500);
    if (!edited.ok) throw new Error("update failed");
    saveState({ ...base(), sources: edited.sources, attachments: [] });
    expect(loadState()!.sources[0]).toMatchObject({ title: "Renamed", year: 1999, createdAt: T0, updatedAt: T0 + 500 });
  });

  it("persists soft deletion and restoration, with attachments and citations untouched", () => {
    const attachments = [{ documentId: "d1", sourceId: "S1", addedAt: T0 }];
    const deleted = softDeleteSource([src("S1"), src("S2")], "S1", T0 + 7);
    saveState({ ...base(), sources: deleted, attachments });
    let s = loadState()!;
    expect(s.sources.find((x) => x.id === "S1")!.deletedAt).toBe(T0 + 7);
    expect(s.sources).toHaveLength(2);
    expect(s.attachments).toEqual(attachments);
    expect(s.projects[0].documents[0].content).toContain('data-citation="S1"');

    saveState({ ...base(), sources: restoreSource(s.sources, "S1"), attachments: s.attachments });
    s = loadState()!;
    expect(s.sources.find((x) => x.id === "S1")!.deletedAt).toBeUndefined();
    expect(s.attachments).toEqual(attachments);
  });

  it("persists attachments, including an attached-but-uncited source on several documents", () => {
    const attachments = [
      { documentId: "d1", sourceId: "S1", addedAt: T0 },
      { documentId: "d2", sourceId: "S1", addedAt: T0 + 1 },
      { documentId: "d2", sourceId: "S2", addedAt: T0 + 2 },
    ];
    saveState({ ...base(), sources: [src("S1"), src("S2")], attachments });
    expect(loadState()!.attachments).toEqual(attachments);
  });

  it("restores the invariant on load: a cited source with no stored attachment is attached", () => {
    saveState({ ...base(), sources: [src("S1")], attachments: [] });
    expect(loadState()!.attachments.map((a) => `${a.documentId}:${a.sourceId}`)).toEqual(["d1:S1"]);
  });

  it("a detached, uncited source stays detached across a reload", () => {
    saveState({ ...base(), sources: [src("S1"), src("S3")], attachments: [{ documentId: "d1", sourceId: "S1", addedAt: T0 }] });
    expect(loadState()!.attachments.some((a) => a.sourceId === "S3")).toBe(false);
  });

  it("round-trips the seed library and its attachments", () => {
    saveState({ projects: [INITIAL_PROJECT], sources: INITIAL_SOURCES, attachments: INITIAL_ATTACHMENTS, activeDocId: "literature-review", activeProjectId: INITIAL_PROJECT.id });
    const s = loadState()!;
    expect(s.sources).toEqual(INITIAL_SOURCES);
    expect(s.attachments).toEqual(INITIAL_ATTACHMENTS);
    expect(s.projects[0].documents.map((d) => d.content)).toEqual(INITIAL_PROJECT.documents.map((d) => d.content));
  });

  it("generates ids after a reload that cannot collide with migrated S-ids", () => {
    writeV(2);
    const s = loadState()!;
    const r = createSource(s.sources, { title: "New" }, T0 + 1);
    if (!r.ok) throw new Error("create failed");
    expect(new Set(r.sources.map((x) => x.id)).size).toBe(r.sources.length);
  });
});

describe("rejecting bad stored data", () => {
  const v3 = (over: object) =>
    store.setItem(KEY, JSON.stringify({ version: 3, savedAt: T0, projects: [project("p", { d1: cite("S1") })], sources: [src("S1")], attachments: [], activeDocId: "d1", activeProjectId: "p", ...over }));

  it("drops invalid and duplicate sources, warns, and keeps the original under the corrupt key", () => {
    v3({ sources: [src("S1"), { id: "bad" }, src("S1", { title: "dupe" }), null] });
    const s = loadState()!;
    expect(s.sources.map((x) => [x.id, x.title])).toEqual([["S1", "Title of S1"]]);
    expect(store.getItem(CORRUPT)).not.toBeNull();
    expect(console.warn).toHaveBeenCalled();
  });

  it("prunes attachments for missing documents or sources and collapses repeated pairs", () => {
    v3({ attachments: [
      { documentId: "d1", sourceId: "S1", addedAt: T0 },
      { documentId: "d1", sourceId: "S1", addedAt: T0 + 5 },
      { documentId: "ghost", sourceId: "S1", addedAt: T0 },
      { documentId: "d1", sourceId: "ghost", addedAt: T0 },
    ] });
    expect(loadState()!.attachments).toEqual([{ documentId: "d1", sourceId: "S1", addedAt: T0 }]);
  });

  it("drops malformed attachment rows and records the original", () => {
    v3({ attachments: [{ documentId: 3 }, "x", { documentId: "d1", sourceId: "S1", addedAt: T0 }] });
    expect(loadState()!.attachments).toHaveLength(1);
    expect(store.getItem(CORRUPT)).not.toBeNull();
  });

  it("rebuilds attachments when the field is missing entirely", () => {
    store.setItem(KEY, JSON.stringify({ version: 3, savedAt: T0, projects: [project("p", { d1: cite("S1") })], sources: [src("S1")], activeDocId: "d1" }));
    expect(loadState()!.attachments).toHaveLength(1);
  });

  it("returns null for unreadable JSON and keeps the blob", () => {
    store.setItem(KEY, "{not json");
    expect(loadState()).toBeNull();
    expect(store.getItem(CORRUPT)).toBe("{not json");
  });

  it("returns null for an unknown version", () => {
    store.setItem(KEY, JSON.stringify({ version: 99, projects: [], sources: [] }));
    expect(loadState()).toBeNull();
  });

  it("returns null when nothing is stored", () => {
    expect(loadState()).toBeNull();
  });

  it("reports a failed write instead of throwing", () => {
    store.setItem = () => { throw new Error("quota"); };
    expect(saveState({ projects: [INITIAL_PROJECT], sources: [], attachments: [], activeDocId: null, activeProjectId: "ml-research" })).toBe(false);
  });
});

describe("upgrading from version 3 (cached citation labels)", () => {
  const BACKUP_V4 = "scholara:backup:pre-v4";
  const label = (id: string, text: string) => `<span data-citation="${id}" data-label="${text}">[${text}]</span>`;
  const v3 = () =>
    JSON.stringify({
      version: 3,
      savedAt: T0,
      projects: [project("p", { d1: `<p>${label("S1", "Turing 1950")} ${label("ghost", "Gone 1999")}</p>` })],
      sources: [src("S1")],
      attachments: [],
      activeDocId: "d1",
      activeProjectId: "p",
    });

  it("drops the cached label where the id resolves and keeps it on a citation that cannot resolve", () => {
    store.setItem(KEY, v3());
    const html = loadState()!.projects[0].documents[0].content;
    expect(html).not.toContain('data-label="Turing 1950"');
    expect(html).toContain('data-citation="S1"');
    expect(html).toContain('data-label="Gone 1999"');
    expect(html).toContain('data-citation="ghost"');
  });

  it("returns version 4, keeps one backup of the original and never rewrites the stored payload on load", () => {
    const original = v3();
    store.setItem(KEY, original);
    expect(loadState()!.version).toBe(5);
    expect(store.getItem(BACKUP_V4)).toBe(original);
    expect(store.getItem(KEY)).toBe(original);
    store.setItem(KEY, original.replace("Turing 1950", "Changed"));
    loadState();
    expect(store.getItem(BACKUP_V4)).toBe(original); // the first backup is never overwritten
  });

  it("is repeatable: saving then loading again changes nothing", () => {
    store.setItem(KEY, v3());
    const first = loadState()!;
    expect(saveState({ projects: first.projects, sources: first.sources, attachments: first.attachments, activeDocId: first.activeDocId, activeProjectId: first.activeProjectId })).toBe(true);
    const second = loadState()!;
    expect(second.projects).toEqual(first.projects);
    expect(JSON.parse(store.getItem(KEY)!).version).toBe(5);
  });
});
