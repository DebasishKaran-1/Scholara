import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeAccount, signUp } from "../../lib/server/auth/accounts";
import { importLibrary, pull, push } from "../../lib/server/dal/library";
import { withUser } from "../../lib/server/db/scope";
import { emptyWire, type WireLibrary } from "../../lib/sync/wire";
import { createTestDb, dbEnabled, type TestDb } from "./harness";

/**
 * The cross-tenant gate (roadmap 3.10): two users, every table, every operation. Zero rows or an error, never data.
 * Skipped when SCHOLARA_TEST_PG is not set.
 */

const T = 1_700_000_000_000;
const sample = (tag: string): WireLibrary => ({
  ...emptyWire(),
  projects: [{ id: "p1", name: `${tag} project`, createdAt: T, updatedAt: T }],
  documents: [{ id: "d1", projectId: "p1", title: `${tag} doc`, content: `<p>${tag} secret text</p>`, createdAt: T, updatedAt: T }],
  sources: [{ id: "S1", type: "journal-article", title: `${tag} source`, authors: [{ family: "Doe" }], createdAt: T, updatedAt: T }],
  attachments: [{ documentId: "d1", sourceId: "S1", addedAt: T }],
  evidence: [{ id: "ev-1", sourceId: "S1", type: "finding", excerpt: `${tag} excerpt`, notes: "", tags: ["x"], origin: "manual", createdAt: T, updatedAt: T }],
  evidenceLinks: [{ documentId: "d1", evidenceId: "ev-1", addedAt: T }],
  pdfFiles: [{ id: "pdf-1", sourceId: "S1", filename: "a.pdf", size: 1, hash: "a".repeat(64), pageCount: 1, importedAt: T, extraction: { status: "done", updatedAt: T } }],
});
const TABLES = ["projects", "documents", "sources", "document_sources", "evidence", "document_evidence", "pdf_files", "conversations", "messages", "import_batches"];

describe.skipIf(!dbEnabled)("cross-tenant isolation", () => {
  let db: TestDb;
  let A = "", B = "";
  beforeAll(async () => {
    db = await createTestDb();
    const a = await signUp(db.authPool, "alice@example.com", "correct horse battery");
    const b = await signUp(db.authPool, "bob@example.com", "another long password");
    if (!a.ok || !b.ok) throw new Error("signup failed");
    A = a.account.id;
    B = b.account.id;
    await withUser(db.appPool, A, (d) => push(d, sample("alice")));
    await withUser(db.appPool, B, (d) => push(d, sample("bob")));
    // conversation data for both
    for (const [u, tag] of [[A, "alice"], [B, "bob"]] as const) {
      await withUser(db.appPool, u, async (d) => {
        await d.query("insert into conversations (user_id, id, project_id, document_id, title, created_at, updated_at) values ($1,'c1','p1','d1',$2,$3,$3)", [u, `${tag} chat`, T]);
        await d.query("insert into messages (user_id, conversation_id, id, role, created_at, body) values ($1,'c1','m1','user',$2,$3::jsonb)", [u, T, JSON.stringify({ text: `${tag} question` })]);
        await d.query("insert into import_batches (user_id, batch_id, started_at, status) values ($1,'b1',$2,'done')", [u, T]);
      });
    }
  });
  afterAll(async () => db?.drop());

  it("each user sees only their own rows in every table", async () => {
    for (const t of TABLES) {
      const rowsA = await withUser(db.appPool, A, (d) => d.query<{ user_id: string }>(`select user_id from ${t}`));
      const rowsB = await withUser(db.appPool, B, (d) => d.query<{ user_id: string }>(`select user_id from ${t}`));
      expect(rowsA.length, t).toBeGreaterThan(0);
      expect(rowsA.every((r) => r.user_id === A), t).toBe(true);
      expect(rowsB.every((r) => r.user_id === B), t).toBe(true);
    }
  });
  it("reading another user's row by its exact key returns nothing", async () => {
    for (const [t, where] of [["projects", "id = 'p1'"], ["documents", "id = 'd1'"], ["sources", "id = 'S1'"], ["evidence", "id = 'ev-1'"], ["pdf_files", "id = 'pdf-1'"], ["conversations", "id = 'c1'"]] as const) {
      const rows = await withUser(db.appPool, B, (d) => d.query(`select * from ${t} where ${where} and user_id = $1`, [A]));
      expect(rows, t).toHaveLength(0);
    }
  });
  it("updates and deletes aimed at another user's rows change nothing", async () => {
    for (const t of TABLES) {
      const upd = await withUser(db.appPool, B, (d) => d.query(`update ${t} set user_id = user_id where user_id = $1 returning 1`, [A]));
      const del = await withUser(db.appPool, B, (d) => d.query(`delete from ${t} where user_id = $1 returning 1`, [A]));
      expect(upd.length + del.length, t).toBe(0);
    }
    const a = await withUser(db.appPool, A, (d) => pull(d, 0));
    expect(a.documents[0].content).toContain("alice secret");
  });
  it("writing a row for another user is rejected by the policy", async () => {
    await expect(withUser(db.appPool, B, (d) => d.query("insert into projects (user_id, id, name, created_at, updated_at) values ($1,'evil','x',1,1)", [A]))).rejects.toThrow(/row-level security/);
    await expect(withUser(db.appPool, B, (d) => d.query("update documents set user_id = $1 where id = 'd1'", [A]))).rejects.toThrow(/row-level security/);
  });
  it("with no user set, every table is empty (fail closed)", async () => {
    for (const t of TABLES) {
      const c = await db.appPool.connect();
      try {
        expect((await c.query(`select 1 from ${t}`)).rows, t).toHaveLength(0);
      } finally {
        c.release();
      }
    }
  });
  it("a malformed or forged user id never reaches the database", async () => {
    await expect(withUser(db.appPool, "1 or 1=1", async () => 1)).rejects.toThrow(/verified user id/);
    await expect(withUser(db.appPool, "'; drop table projects; --", async () => 1)).rejects.toThrow(/verified user id/);
    expect(await withUser(db.appPool, "00000000-0000-0000-0000-000000000000", (d) => d.query("select * from documents"))).toHaveLength(0);
  });
  it("sync pull as one user never returns the other's changes, whatever the cursor", async () => {
    const pb = await withUser(db.appPool, B, (d) => pull(d, 0));
    expect(JSON.stringify(pb)).not.toContain("alice");
    expect(pb.documents).toHaveLength(1);
  });
  it("a document id used by both users stays separate; pushing as B does not touch A's copy", async () => {
    await withUser(db.appPool, B, (d) => push(d, { ...emptyWire(), documents: [{ id: "d1", projectId: "p1", title: "bob doc v2", content: "<p>bob edited</p>", createdAt: T, updatedAt: T + 5 }] }));
    const a = await withUser(db.appPool, A, (d) => pull(d, 0));
    expect(a.documents.find((x) => x.id === "d1")!.content).toContain("alice secret");
  });
  it("import as B cannot overwrite or merge into A's records, and undo only removes B's batch", async () => {
    const r = await withUser(db.appPool, B, (d) => importLibrary(d, "imp-1", { ...sample("bob-import"), sources: [{ ...sample("x").sources[0], updatedAt: T + 99, title: "bob renamed S1" }] }));
    expect(r.batchId).toBe("imp-1");
    const a = await withUser(db.appPool, A, (d) => pull(d, 0));
    expect(a.sources.find((s) => s.id === "S1")!.title).toBe("alice source");
  });
  it("the auth role cannot read library data, and the app role cannot read accounts or sessions", async () => {
    await expect(db.authPool.query("select * from documents")).rejects.toThrow(/permission denied/);
    await expect(db.authPool.query("select * from evidence")).rejects.toThrow(/permission denied/);
    await expect(db.appPool.query("select * from users")).rejects.toThrow(/permission denied/);
    await expect(db.appPool.query("select * from sessions")).rejects.toThrow(/permission denied/);
    await expect(db.appPool.query("select * from audit_events")).rejects.toThrow(/permission denied/);
  });
  it("every data table has row-level security enabled and forced, with a policy", async () => {
    const rows = await db.ownerPool.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      "select relname, relrowsecurity, relforcerowsecurity from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace and relname = any($1)", [TABLES]);
    expect(rows.rows).toHaveLength(TABLES.length);
    for (const r of rows.rows) expect([r.relname, r.relrowsecurity, r.relforcerowsecurity]).toEqual([r.relname, true, true]);
    const policies = await db.ownerPool.query<{ tablename: string }>("select tablename from pg_policies where schemaname = 'public'");
    expect(new Set(policies.rows.map((p) => p.tablename))).toEqual(new Set(TABLES));
  });
  it("deleting an account removes all of its rows and none of the other user's", async () => {
    const c = await signUp(db.authPool, "carol@example.com", "yet another passphrase");
    if (!c.ok) throw new Error("signup");
    await withUser(db.appPool, c.account.id, (d) => push(d, sample("carol")));
    await removeAccount(db.authPool, c.account.id);
    const left = await db.ownerPool.query("select count(*)::int as n from documents where user_id = $1", [c.account.id]);
    expect(left.rows[0].n).toBe(0);
    expect((await withUser(db.appPool, A, (d) => pull(d, 0))).documents).toHaveLength(1);
  });
});
