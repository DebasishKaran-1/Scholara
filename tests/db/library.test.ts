import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signUp } from "../../lib/server/auth/accounts";
import { importLibrary, liveCounts, pull, push, undoImport } from "../../lib/server/dal/library";
import { withUser } from "../../lib/server/db/scope";
import { rollback } from "../../lib/server/db/migrate";
import { emptyWire, type WireLibrary } from "../../lib/sync/wire";
import { createTestDb, dbEnabled, MIGRATIONS, type TestDb } from "./harness";

const T = 1_700_000_000_000;
const lib = (over: Partial<WireLibrary> = {}): WireLibrary => ({
  ...emptyWire(),
  projects: [{ id: "p1", name: "Thesis", createdAt: T, updatedAt: T }],
  documents: [{ id: "d1", projectId: "p1", title: "Chapter one", content: '<p>Text <span data-citation="S1" role="button">[S1]</span></p>', createdAt: T, updatedAt: T }],
  sources: [{ id: "S1", type: "journal-article", title: "A paper", authors: [{ given: "Ada", family: "Lovelace" }], year: 2020, doi: "10.1/x", createdAt: T, updatedAt: T }],
  attachments: [{ documentId: "d1", sourceId: "S1", addedAt: T }],
  evidence: [
    { id: "ev-1", sourceId: "S1", type: "finding", excerpt: "A finding", notes: "mine", pages: "4", tags: ["a", "b"], origin: "pdf", pdf: { fileId: "pdf-1", page: 4 }, createdAt: T, updatedAt: T },
    { id: "ev-dangling", sourceId: "S-gone", type: "note", excerpt: "points nowhere", notes: "", tags: [], origin: "manual", createdAt: T, updatedAt: T },
  ],
  evidenceLinks: [{ documentId: "d1", evidenceId: "ev-1", addedAt: T }],
  pdfFiles: [{ id: "pdf-1", sourceId: "S1", filename: "a.pdf", size: 10, hash: "b".repeat(64), pageCount: 5, importedAt: T, extraction: { status: "done", pagesWithText: 5, updatedAt: T } }],
  ...over,
});

describe.skipIf(!dbEnabled)("library data access", () => {
  let db: TestDb;
  let U = "";
  beforeAll(async () => {
    db = await createTestDb();
    const r = await signUp(db.authPool, "u@example.com", "a long enough password");
    if (!r.ok) throw new Error("signup");
    U = r.account.id;
  });
  afterAll(async () => db?.drop());
  const as = <T,>(f: Parameters<typeof withUser<T>>[2]) => withUser(db.appPool, U, f);

  it("pushes a library and pulls it back with ids, relationships and the dangling reference preserved", async () => {
    const res = await as((d) => push(d, lib()));
    expect(res.conflicts).toEqual([]);
    expect(res.applied).toMatchObject({ projects: 1, documents: 1, sources: 1, attachments: 1, evidence: 2, evidenceLinks: 1, pdfFiles: 1 });
    const got = await as((d) => pull(d, 0));
    expect(got.documents[0]).toMatchObject({ id: "d1", projectId: "p1", title: "Chapter one" });
    expect(got.documents[0].content).toContain('data-citation="S1"');
    expect(got.sources[0]).toMatchObject({ id: "S1", doi: "10.1/x", year: 2020, authors: [{ given: "Ada", family: "Lovelace" }] });
    expect(got.evidence.find((e) => e.id === "ev-1")).toMatchObject({ pdf: { fileId: "pdf-1", page: 4 }, tags: ["a", "b"], pages: "4", origin: "pdf" });
    expect(got.evidence.find((e) => e.id === "ev-dangling")!.sourceId).toBe("S-gone");
    expect(got.evidenceLinks).toHaveLength(1);
    expect(got.pdfFiles[0]).toMatchObject({ id: "pdf-1", hash: "b".repeat(64) });
  });
  it("pull with the returned cursor returns nothing; a later change returns only that record", async () => {
    const first = await as((d) => pull(d, 0));
    expect((await as((d) => pull(d, first.cursor))).sources).toHaveLength(0);
    await as((d) => push(d, { ...emptyWire(), sources: [{ ...lib().sources[0], title: "Renamed", updatedAt: T + 10 }] }));
    const next = await as((d) => pull(d, first.cursor));
    expect(next.sources.map((s) => s.title)).toEqual(["Renamed"]);
    expect(next.documents).toHaveLength(0);
    expect(next.cursor).toBeGreaterThan(first.cursor);
  });
  it("last write wins per record: an older update does not overwrite a newer one", async () => {
    await as((d) => push(d, { ...emptyWire(), sources: [{ ...lib().sources[0], title: "Stale", updatedAt: T + 1 }] }));
    expect((await as((d) => pull(d, 0))).sources[0].title).toBe("Renamed");
  });
  it("deletes are tombstones that pull returns, for every record kind", async () => {
    const before = await as((d) => pull(d, 0));
    await as((d) => push(d, { ...emptyWire(),
      evidence: [{ ...lib().evidence[0], updatedAt: T + 20, deletedAt: T + 20 }],
      attachments: [{ documentId: "d1", sourceId: "S1", addedAt: T, deletedAt: T + 20 }],
      evidenceLinks: [{ documentId: "d1", evidenceId: "ev-1", addedAt: T, deletedAt: T + 20 }] }));
    const after = await as((d) => pull(d, before.cursor));
    expect(after.evidence[0].deletedAt).toBe(T + 20);
    expect(after.attachments[0].deletedAt).toBe(T + 20);
    expect(after.evidenceLinks[0].deletedAt).toBe(T + 20);
    // a re-attach after the removal wins over the old tombstone
    await as((d) => push(d, { ...emptyWire(), attachments: [{ documentId: "d1", sourceId: "S1", addedAt: T + 30 }] }));
    expect((await as((d) => pull(d, 0))).attachments[0].deletedAt).toBeUndefined();
  });
  it("documents use optimistic concurrency: a stale edit is reported as a conflict with the server copy, and nothing is overwritten", async () => {
    const cur = (await as((d) => pull(d, 0))).documents[0];
    await as((d) => push(d, { ...emptyWire(), documents: [{ ...cur, content: "<p>edit on device 1</p>", updatedAt: T + 40, baseRev: cur.rev }] }));
    const res = await as((d) => push(d, { ...emptyWire(), documents: [{ ...cur, content: "<p>edit on device 2</p>", updatedAt: T + 41, baseRev: cur.rev }] }));
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0].server.content).toBe("<p>edit on device 1</p>");
    expect((await as((d) => pull(d, 0))).documents[0].content).toBe("<p>edit on device 1</p>");
  });
  it("sanitises document HTML on the way in", async () => {
    await as((d) => push(d, { ...emptyWire(), documents: [{ id: "dx", projectId: "p1", title: "x", content: '<p onclick="x()">hi<script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">l</a></p>', createdAt: T, updatedAt: T }] }));
    const c = (await as((d) => pull(d, 0))).documents.find((x) => x.id === "dx")!.content;
    expect(c).toBe("<p>hi<a>l</a></p>");
  });
  it("a document pushed for an unknown project creates the project, so a push is never half-applied", async () => {
    await as((d) => push(d, { ...emptyWire(), documents: [{ id: "orph", projectId: "p-new", title: "o", content: "<p>o</p>", createdAt: T, updatedAt: T }] }));
    expect((await as((d) => pull(d, 0))).projects.some((p) => p.id === "p-new")).toBe(true);
  });
});

describe.skipIf(!dbEnabled)("import (M6-G)", () => {
  let db: TestDb;
  let U = "";
  beforeAll(async () => {
    db = await createTestDb();
    const r = await signUp(db.authPool, "i@example.com", "a long enough password");
    if (!r.ok) throw new Error("signup");
    U = r.account.id;
  });
  afterAll(async () => db?.drop());
  const as = <T,>(f: Parameters<typeof withUser<T>>[2]) => withUser(db.appPool, U, f);

  it("imports a library and reports counts that match what was sent", async () => {
    const r = await as((d) => importLibrary(d, "b1", lib()));
    expect(r.created).toMatchObject({ projects: 1, documents: 1, sources: 1, attachments: 1, evidence: 2, evidenceLinks: 1, pdfFiles: 1 });
    expect(await as((d) => liveCounts(d))).toMatchObject({ projects: 1, documents: 1, sources: 1, evidence: 2, pdfFiles: 1 });
  });
  it("importing the same library again changes nothing (idempotent)", async () => {
    const before = await as((d) => pull(d, 0));
    const r = await as((d) => importLibrary(d, "b1", lib()));
    expect(Object.values(r.created).reduce((a, b) => a + b, 0) + Object.values(r.updated).reduce((a, b) => a + b, 0)).toBe(0);
    expect(r.conflictedCopies).toEqual([]);
    const after = await as((d) => pull(d, 0));
    expect(after.cursor).toBe(before.cursor);
  });
  it("same id with different document text keeps both; the older becomes a conflicted copy, and a repeat finds the copy", async () => {
    const edited = lib({ documents: [{ ...lib().documents[0], content: "<p>edited later</p>", updatedAt: T + 500 }] });
    const r = await as((d) => importLibrary(d, "b2", edited));
    expect(r.conflictedCopies).toHaveLength(1);
    const docs = (await as((d) => pull(d, 0))).documents;
    expect(docs.find((x) => x.id === "d1")!.content).toBe("<p>edited later</p>");
    const copy = docs.find((x) => x.id === r.conflictedCopies[0].copyId)!;
    expect(copy.title).toContain("(conflicted copy)");
    expect(copy.content).toContain("data-citation");
    const again = await as((d) => importLibrary(d, "b2", edited));
    expect(again.conflictedCopies).toEqual([]);
    expect((await as((d) => pull(d, 0))).documents).toHaveLength(2);
  });
  it("undo removes only the rows that batch created", async () => {
    const r = await as((d) => importLibrary(d, "b3", lib({ sources: [...lib().sources, { id: "S2", type: "book", title: "Only in b3", authors: [{ family: "X" }], createdAt: T, updatedAt: T }] })));
    expect(r.created.sources).toBe(1);
    const removed = await as((d) => undoImport(d, "b3"));
    expect(removed.sources).toBe(1);
    const s = (await as((d) => pull(d, 0))).sources.map((x) => x.id);
    expect(s).toEqual(["S1"]);
  });
  it("a large library imports in one batch", async () => {
    const big = lib({
      sources: Array.from({ length: 500 }, (_, i) => ({ id: `src-${i}`, type: "book" as const, title: `Book ${i}`, authors: [{ family: `A${i}` }], createdAt: T, updatedAt: T })),
      evidence: Array.from({ length: 800 }, (_, i) => ({ id: `ev-${i}`, sourceId: `src-${i % 500}`, type: "quotation" as const, excerpt: `Quote ${i}`, notes: "", tags: [], origin: "manual" as const, createdAt: T, updatedAt: T })),
    });
    const t0 = Date.now();
    await as((d) => importLibrary(d, "big", big));
    expect(Date.now() - t0).toBeLessThan(30000);
    expect((await as((d) => liveCounts(d))).sources).toBe(501);
  });
});

describe.skipIf(!dbEnabled)("migrations", () => {
  it("apply cleanly to an empty database, are recorded once, and the last one rolls back", async () => {
    const db = await createTestDb();
    try {
      const v = await db.ownerPool.query("select version from schema_migrations order by version");
      expect(v.rows.length).toBeGreaterThan(0);
      const { migrate } = await import("../../lib/server/db/migrate");
      expect((await migrate(db.ownerUrl, MIGRATIONS)).applied).toEqual([]);
      const regclass = async (t: string) => (await db.ownerPool.query("select to_regclass($1) as t", [`public.${t}`])).rows[0].t;
      const hasColumn = async (t: string, c: string) => (await db.ownerPool.query("select 1 from information_schema.columns where table_name = $1 and column_name = $2", [t, c])).rows.length > 0;
      const last = await rollback(db.ownerUrl, MIGRATIONS);
      expect(last).toBe(v.rows.at(-1).version);
      // the last migration (email sign-in codes) rolls back on its own, leaving the ones before it untouched
      expect(await regclass("otp_codes")).toBeNull();
      expect(await hasColumn("users", "google_sub")).toBe(true);
      expect(await regclass("email_tokens")).not.toBeNull();
      expect(await regclass("rate_limits")).not.toBeNull();
      expect(await regclass("projects")).not.toBeNull();
      expect((await migrate(db.ownerUrl, MIGRATIONS)).applied).toEqual([last]);
      // every migration rolls back, newest first, leaving no tables behind
      for (let i = 0; i < v.rows.length; i++) await rollback(db.ownerUrl, MIGRATIONS);
      expect(await regclass("projects")).toBeNull();
      expect(await regclass("users")).toBeNull();
      expect((await migrate(db.ownerUrl, MIGRATIONS)).applied).toEqual(v.rows.map((r) => r.version));
    } finally {
      await db.drop();
    }
  });
});
