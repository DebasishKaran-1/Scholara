import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signUp } from "../../lib/server/auth/accounts";
import { pull, push } from "../../lib/server/dal/library";
import { withUser } from "../../lib/server/db/scope";
import type { LocalLibrary } from "../../lib/store/cloud";
import { syncOnce, type SyncApi, type SyncHost } from "../../lib/store/sync-engine";
import { emptySyncState, type SyncState } from "../../lib/store/sync";
import { createTestDb, dbEnabled, type TestDb } from "./harness";

/** Two devices and one real database: the sync engine against the real data layer. */

const T = 1_700_000_000_000;
let db: TestDb;
let uid = "";
let other = "";
let clock = T + 10_000;

const api = (userId: string, hooks: { beforePush?: () => void; down?: () => boolean } = {}): SyncApi => ({
  pull: async (cursor) => {
    if (hooks.down?.()) return { ok: false, status: 0, code: "network", message: "offline" };
    return { ok: true, value: await withUser(db.appPool, userId, (d) => pull(d, cursor)) };
  },
  push: async (lib) => {
    if (hooks.down?.()) return { ok: false, status: 0, code: "network", message: "offline" };
    hooks.beforePush?.();
    return { ok: true, value: await withUser(db.appPool, userId, (d) => push(d, JSON.parse(JSON.stringify(lib)))) };
  },
});

class Device {
  lib: LocalLibrary;
  state: SyncState = emptySyncState();
  applied = 0;
  constructor(lib?: LocalLibrary) {
    this.lib = lib ?? { projects: [], sources: [], attachments: [], evidence: [], evidenceLinks: [] };
  }
  host(): SyncHost {
    return {
      getLibrary: () => this.lib,
      applyLibrary: (next) => { this.lib = next; this.applied++; },
      loadState: () => this.state,
      saveState: (s) => { this.state = s; },
      now: () => ++clock,
    };
  }
  sync(a: SyncApi) { return syncOnce(a, this.host()); }
  doc(id: string) { return this.lib.projects.flatMap((p) => p.documents).find((d) => d.id === id); }
  edit(id: string, content: string) {
    this.lib = { ...this.lib, projects: this.lib.projects.map((p) => ({ ...p, documents: p.documents.map((d) => (d.id === id ? { ...d, content, updatedAt: ++clock } : d)) })) };
  }
}

const seed = (): LocalLibrary => ({
  projects: [{ id: "p1", name: "Thesis", documents: [{ id: "d1", projectId: "p1", title: "Chapter one", content: '<p>Start <span data-citation="S1" role="button">[S1]</span></p>', createdAt: T, updatedAt: T }, { id: "d2", projectId: "p1", title: "Notes", content: "<p>n</p>", createdAt: T, updatedAt: T }] }],
  sources: [{ id: "S1", type: "journal-article", title: "A paper", authors: [{ given: "Ada", family: "Lovelace" }], year: 2020, createdAt: T, updatedAt: T }],
  attachments: [{ documentId: "d1", sourceId: "S1", addedAt: T }],
  evidence: [{ id: "ev-1", sourceId: "S1", type: "finding", excerpt: "A finding", notes: "", pages: "4", tags: ["a"], origin: "manual", createdAt: T, updatedAt: T }],
  evidenceLinks: [{ documentId: "d1", evidenceId: "ev-1", addedAt: T }],
});

describe.skipIf(!dbEnabled)("continuous sync", () => {
  beforeAll(async () => {
    db = await createTestDb();
    uid = (await signUp(db.authPool, "a@example.com", "a long enough password") as { ok: true; account: { id: string } }).account.id;
    other = (await signUp(db.authPool, "b@example.com", "a long enough password") as { ok: true; account: { id: string } }).account.id;
  });
  afterAll(async () => db?.drop());

  it("a first sync uploads everything and a second device receives it with ids and citations intact", async () => {
    const a = new Device(seed());
    const r = await a.sync(api(uid));
    expect(r).toMatchObject({ ok: true });
    const b = new Device();
    const rb = await b.sync(api(uid));
    expect(rb).toMatchObject({ ok: true });
    expect(b.doc("d1")?.content).toBe(a.doc("d1")?.content);
    expect(b.lib.sources.map((s) => s.id)).toEqual(["S1"]);
    expect(b.lib.attachments).toEqual([expect.objectContaining({ documentId: "d1", sourceId: "S1" })]);
    expect(b.lib.evidence[0]).toMatchObject({ id: "ev-1", pages: "4", tags: ["a"] });
    expect(b.lib.evidenceLinks).toHaveLength(1);
    expect(b.lib.projects[0].documents.map((d) => d.id)).toEqual(["d1", "d2"]);
  });

  it("syncing again changes nothing and sends nothing (no duplicate writes)", async () => {
    const b = new Device();
    await b.sync(api(uid));
    const before = JSON.stringify(b.lib);
    const r = await b.sync(api(uid));
    expect(r).toMatchObject({ ok: true, sent: 0, received: 0 });
    expect(JSON.stringify(b.lib)).toBe(before);
    expect((await db.ownerPool.query("select count(*)::int n from documents where user_id=$1", [uid])).rows[0].n).toBe(2);
  });

  it("an edit on one device reaches the other; the receiving device did not edit, so no conflict", async () => {
    const a = new Device(), b = new Device();
    await a.sync(api(uid)); await b.sync(api(uid));
    a.edit("d2", "<p>edited on A</p>");
    await a.sync(api(uid));
    const r = await b.sync(api(uid));
    expect(b.doc("d2")?.content).toBe("<p>edited on A</p>");
    expect(r).toMatchObject({ ok: true, conflictedCopies: 0 });
  });

  it("the same document edited on both devices keeps both texts as a conflicted copy, on both devices", async () => {
    const a = new Device(), b = new Device();
    await a.sync(api(uid)); await b.sync(api(uid));
    a.edit("d1", "<p>A's version</p>");
    b.edit("d1", "<p>B's version</p>");
    await a.sync(api(uid));
    const r = await b.sync(api(uid));
    expect(r).toMatchObject({ ok: true, conflictedCopies: 1 });
    const texts = (d: Device) => d.lib.projects.flatMap((p) => p.documents).map((x) => x.content);
    expect(texts(b)).toEqual(expect.arrayContaining(["<p>A's version</p>", "<p>B's version</p>"]));
    expect(b.lib.projects[0].documents.some((d) => d.title.includes("(conflicted copy)"))).toBe(true);
    await a.sync(api(uid));
    expect(texts(a).sort()).toEqual(texts(b).sort());
    // and it settles: another round changes nothing
    expect(await a.sync(api(uid))).toMatchObject({ ok: true, sent: 0, conflictedCopies: 0 });
    expect(await b.sync(api(uid))).toMatchObject({ ok: true, sent: 0, conflictedCopies: 0 });
  });

  it("a deletion propagates; an edit made elsewhere beats a deletion", async () => {
    const a = new Device(), b = new Device();
    await a.sync(api(uid)); await b.sync(api(uid));
    a.lib = { ...a.lib, evidence: [], evidenceLinks: [] };
    await a.sync(api(uid));
    await b.sync(api(uid));
    expect(b.lib.evidence).toHaveLength(0);
    expect(b.lib.evidenceLinks).toHaveLength(0);
    // d2 deleted on A, edited on B: B keeps its edit and the document comes back on A
    const drop = (d: Device) => { d.lib = { ...d.lib, projects: d.lib.projects.map((p) => ({ ...p, documents: p.documents.filter((x) => x.id !== "d2") })) }; };
    drop(a);
    b.edit("d2", "<p>B kept writing</p>");
    await a.sync(api(uid));
    await b.sync(api(uid));
    expect(b.doc("d2")?.content).toBe("<p>B kept writing</p>");
    await a.sync(api(uid));
    expect(a.doc("d2")?.content).toBe("<p>B kept writing</p>");
  });

  it("offline: nothing is lost, the outcome says offline, and the next sync catches up", async () => {
    const a = new Device(), b = new Device();
    await a.sync(api(uid)); await b.sync(api(uid));
    a.edit("d2", "<p>written offline</p>");
    const down = await a.sync(api(uid, { down: () => true }));
    expect(down).toMatchObject({ ok: false, kind: "offline" });
    expect(a.doc("d2")?.content).toBe("<p>written offline</p>");
    expect(await a.sync(api(uid))).toMatchObject({ ok: true });
    await b.sync(api(uid));
    expect(b.doc("d2")?.content).toBe("<p>written offline</p>");
  });

  it("an edit made while a request is in flight is kept and sent next time", async () => {
    const a = new Device(), b = new Device();
    await a.sync(api(uid)); await b.sync(api(uid));
    a.edit("d2", "<p>first</p>");
    let once = false;
    await a.sync(api(uid, { beforePush: () => { if (!once) { once = true; a.edit("d2", "<p>typed during the request</p>"); } } }));
    expect(a.doc("d2")?.content).toBe("<p>typed during the request</p>");
    await a.sync(api(uid));
    await b.sync(api(uid));
    expect(b.doc("d2")?.content).toBe("<p>typed during the request</p>");
  });

  it("another account's data never reaches this library, and this library never reaches it", async () => {
    const x = new Device(), y = new Device();
    x.lib = { ...seed(), projects: [{ id: "px", name: "Mine", documents: [{ id: "dx", projectId: "px", title: "secret", content: "<p>secret</p>", createdAt: T, updatedAt: T }] }] };
    await x.sync(api(uid));
    await y.sync(api(other));
    expect(JSON.stringify(y.lib)).not.toContain("secret");
    y.lib = { ...seed(), projects: [{ id: "py", name: "Theirs", documents: [{ id: "dy", projectId: "py", title: "private", content: "<p>private</p>", createdAt: T, updatedAt: T }] }] };
    await y.sync(api(other));
    const fresh = new Device();
    await fresh.sync(api(uid));
    expect(JSON.stringify(fresh.lib)).not.toContain("private");
  });

  it("a rejected session reports unauthorized without touching the library", async () => {
    const a = new Device(seed());
    const before = JSON.stringify(a.lib);
    const r = await syncOnce({ pull: async () => ({ ok: false, status: 401, code: "unauthorized", message: "Sign in" }), push: async () => { throw new Error("no"); } }, a.host());
    expect(r).toMatchObject({ ok: false, kind: "unauthorized" });
    expect(JSON.stringify(a.lib)).toBe(before);
  });

  it("a large library syncs in chunks", async () => {
    const big = seed();
    for (let i = 0; i < 700; i++) big.sources.push({ id: `B${i}`, type: "book", title: `Book ${i}`, authors: [{ family: "X" }], createdAt: T, updatedAt: T });
    for (let i = 0; i < 120; i++) big.projects[0].documents.push({ id: `bd${i}`, projectId: "p1", title: `Doc ${i}`, content: `<p>${i}</p>`, createdAt: T, updatedAt: T });
    const a = new Device(big), b = new Device();
    expect(await a.sync(api(uid))).toMatchObject({ ok: true });
    await b.sync(api(uid));
    expect(b.lib.sources.length).toBeGreaterThanOrEqual(701);
    expect(b.lib.projects[0].documents.length).toBeGreaterThanOrEqual(122);
  });
});
