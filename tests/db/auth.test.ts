import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sessionAccount, signIn, signInWithGoogle, signOut, signOutEverywhere, signUp } from "../../lib/server/auth/accounts";
import { hashPassword, verifyPassword } from "../../lib/server/auth/password";
import { createTestDb, dbEnabled, type TestDb } from "./harness";

describe("password hashing", () => {
  it("verifies the right password only, with a fresh salt each time and no plaintext in the output", async () => {
    const a = await hashPassword("correct horse battery");
    const b = await hashPassword("correct horse battery");
    expect(a).not.toBe(b);
    expect(a.startsWith("scrypt$")).toBe(true);
    expect(a).not.toContain("correct");
    expect(await verifyPassword("correct horse battery", a)).toBe(true);
    expect(await verifyPassword("correct horse batterz", a)).toBe(false);
    expect(await verifyPassword("x", "garbage")).toBe(false);
  });
});

describe.skipIf(!dbEnabled)("accounts and sessions", () => {
  let db: TestDb;
  beforeAll(async () => { db = await createTestDb(); });
  afterAll(async () => db?.drop());
  const pool = () => db.authPool;

  it("signs up, normalises the email, refuses a duplicate in any letter case, and rejects weak input", async () => {
    const r = await signUp(pool(), "  Ann@Example.COM ", "a long enough password", "Ann");
    expect(r.ok && r.account.email).toBe("ann@example.com");
    expect(await signUp(pool(), "ANN@example.com", "a long enough password")).toEqual({ ok: false, error: "email_taken" });
    expect(await signUp(pool(), "not-an-email", "a long enough password")).toEqual({ ok: false, error: "invalid_email" });
    expect(await signUp(pool(), "b@example.com", "short")).toEqual({ ok: false, error: "weak_password" });
  });
  it("never stores the password or the session token in the clear", async () => {
    const r = await signUp(pool(), "c@example.com", "a long enough password");
    if (!r.ok) throw new Error("signup");
    const u = await db.ownerPool.query("select password_hash from users where id = $1", [r.account.id]);
    expect(u.rows[0].password_hash).not.toContain("a long enough password");
    const s = await db.ownerPool.query("select token_hash from sessions where user_id = $1", [r.account.id]);
    expect(s.rows[0].token_hash).not.toBe(r.token);
    expect(s.rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
  });
  it("signs in; a wrong password and an unknown email give the same error", async () => {
    expect((await signIn(pool(), "ann@example.com", "a long enough password")).ok).toBe(true);
    const wrong = await signIn(pool(), "ann@example.com", "nope nope nope nope");
    const unknown = await signIn(pool(), "nobody@example.com", "nope nope nope nope");
    expect(wrong).toEqual({ ok: false, error: "bad_credentials" });
    expect(unknown).toEqual(wrong);
  });
  it("locks the account after repeated failures, even for the right password, then allows it again once the lock expires", async () => {
    await signUp(pool(), "d@example.com", "a long enough password");
    for (let i = 0; i < 8; i++) await signIn(pool(), "d@example.com", "wrong wrong wrong");
    expect(await signIn(pool(), "d@example.com", "a long enough password")).toEqual({ ok: false, error: "locked" });
    await db.ownerPool.query("update users set locked_until = 1 where email = 'd@example.com'");
    expect((await signIn(pool(), "d@example.com", "a long enough password")).ok).toBe(true);
  });
  it("a session token identifies its account, expires, and is ended by sign-out (server side)", async () => {
    const r = await signIn(pool(), "ann@example.com", "a long enough password");
    if (!r.ok) throw new Error("signin");
    expect((await sessionAccount(pool(), r.token))?.email).toBe("ann@example.com");
    expect(await sessionAccount(pool(), undefined)).toBeNull();
    expect(await sessionAccount(pool(), "forged-token")).toBeNull();
    await db.ownerPool.query("update sessions set expires_at = 1 where user_id = $1", [r.account.id]);
    expect(await sessionAccount(pool(), r.token)).toBeNull();
    const r2 = await signIn(pool(), "ann@example.com", "a long enough password");
    if (!r2.ok) throw new Error("signin");
    await signOut(pool(), r2.token);
    expect(await sessionAccount(pool(), r2.token)).toBeNull();
  });
  it("logout everywhere ends every session of the account and no other", async () => {
    const a1 = await signIn(pool(), "ann@example.com", "a long enough password");
    const a2 = await signIn(pool(), "ann@example.com", "a long enough password");
    const c = await signIn(pool(), "c@example.com", "a long enough password");
    if (!a1.ok || !a2.ok || !c.ok) throw new Error("signin");
    await signOutEverywhere(pool(), a1.account.id);
    expect(await sessionAccount(pool(), a1.token)).toBeNull();
    expect(await sessionAccount(pool(), a2.token)).toBeNull();
    expect((await sessionAccount(pool(), c.token))?.email).toBe("c@example.com");
  });
  it("records security events without any content", async () => {
    const e = await db.ownerPool.query("select event from audit_events");
    expect(e.rows.map((r) => r.event)).toEqual(expect.arrayContaining(["signup", "login", "login_failed", "locked", "logout_all"]));
  });
});

describe.skipIf(!dbEnabled)("Google sign-in", () => {
  let db: TestDb;
  beforeAll(async () => { db = await createTestDb(); });
  afterAll(async () => db?.drop());
  const pool = () => db.authPool;

  it("creates a password-less account on first sign-in, then signs the same person back in by their Google subject", async () => {
    const r1 = await signInWithGoogle(pool(), "g-sub-1", "Grace@Example.com", "Grace Hopper");
    expect(r1.account.email).toBe("grace@example.com");
    expect(r1.account.displayName).toBe("Grace Hopper");
    expect(r1.account.emailVerified).toBe(true);
    const row = await db.ownerPool.query("select password_hash, google_sub from users where id = $1", [r1.account.id]);
    expect(row.rows[0].password_hash).toBeNull();
    expect(row.rows[0].google_sub).toBe("g-sub-1");

    const r2 = await signInWithGoogle(pool(), "g-sub-1", "grace@example.com", "Grace Hopper");
    expect(r2.account.id).toBe(r1.account.id);
    expect(r2.token).not.toBe(r1.token); // a fresh session each time, not the same one reused
  });

  it("links Google to an existing password account with the same email, instead of making a second account", async () => {
    const up = await signUp(pool(), "linked@example.com", "a long enough password", "Original Name");
    if (!up.ok) throw new Error("signup");
    const g = await signInWithGoogle(pool(), "g-sub-2", "linked@example.com", "Google Name");
    expect(g.account.id).toBe(up.account.id);
    expect(g.account.displayName).toBe("Original Name"); // linking keeps the existing name, not Google's
    const row = await db.ownerPool.query("select google_sub, password_hash from users where id = $1", [up.account.id]);
    expect(row.rows[0].google_sub).toBe("g-sub-2");
    expect(row.rows[0].password_hash).not.toBeNull(); // the password still works after linking
    expect((await signIn(pool(), "linked@example.com", "a long enough password")).ok).toBe(true);
  });

  it("never locks out or fails: it always finds, links or creates an account and signs it in", async () => {
    const r = await signInWithGoogle(pool(), "g-sub-3", "fresh@example.com", "");
    expect(r.account.displayName).toBe(""); // Google gave no name; the account just has none
    expect((await sessionAccount(pool(), r.token))?.email).toBe("fresh@example.com");
  });

  it("records its own security events without any content", async () => {
    const e = await db.ownerPool.query("select event from audit_events where event like 'google_%'");
    expect(e.rows.map((r) => r.event)).toEqual(expect.arrayContaining(["google_signup", "google_linked", "google_login"]));
  });
});
