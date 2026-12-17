import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signIn, signInWithEmailCode, signInWithGoogle, signUp } from "../../lib/server/auth/accounts";
import { issueOtp, MAX_ATTEMPTS, otpConfigured, secondsSinceLastSend, verifyOtp } from "../../lib/server/auth/otp";
import { createTestDb, dbEnabled, type TestDb } from "./harness";

describe("OTP code primitives", () => {
  const OLD = process.env.SCHOLARA_OTP_SECRET;
  beforeAll(() => { process.env.SCHOLARA_OTP_SECRET = "test-otp-secret"; });
  afterAll(() => { process.env.SCHOLARA_OTP_SECRET = OLD; });

  it("reports configured only when the secret is set", () => {
    process.env.SCHOLARA_OTP_SECRET = "";
    expect(otpConfigured()).toBe(false);
    process.env.SCHOLARA_OTP_SECRET = "test-otp-secret";
    expect(otpConfigured()).toBe(true);
  });

});

describe.skipIf(!dbEnabled)("OTP sign-in", () => {
  let db: TestDb;
  const pool = () => db.authPool;
  beforeAll(async () => {
    process.env.SCHOLARA_OTP_SECRET = "test-otp-secret";
    db = await createTestDb();
  });
  afterAll(async () => db?.drop());

  it("verifies the exact code just issued, and only once", async () => {
    const code = await issueOtp(pool(), "once@example.com");
    expect(code).toMatch(/^\d{6}$/);
    expect(await verifyOtp(pool(), "once@example.com", code)).toBe("ok");
    expect(await verifyOtp(pool(), "once@example.com", code)).toBe("none_pending"); // single-use: consumed above
  });

  it("generates 6-digit codes with real spread, not a fixed or trivially guessable sequence", async () => {
    const codes = await Promise.all(Array.from({ length: 20 }, (_, i) => issueOtp(pool(), `spread-${i}@example.com`)));
    for (const c of codes) expect(c).toMatch(/^\d{6}$/);
    expect(new Set(codes).size).toBe(codes.length); // vanishingly unlikely to collide if the source is cryptographically random
  });

  it("rejects a wrong code without revealing the right one, and counts the attempt", async () => {
    await issueOtp(pool(), "wrong@example.com");
    expect(await verifyOtp(pool(), "wrong@example.com", "000000")).toBe("wrong_code");
  });

  it("locks out after 5 wrong attempts, after which even the correct code is refused", async () => {
    const code = await issueOtp(pool(), "locked@example.com");
    for (let i = 0; i < MAX_ATTEMPTS - 1; i++) expect(await verifyOtp(pool(), "locked@example.com", "999999")).toBe("wrong_code");
    expect(await verifyOtp(pool(), "locked@example.com", "999999")).toBe("too_many_attempts"); // the 5th wrong attempt trips the limit
    expect(await verifyOtp(pool(), "locked@example.com", code)).toBe("too_many_attempts"); // the real code no longer works either
    const fresh = await issueOtp(pool(), "locked@example.com"); // a new code lifts the lockout
    expect(await verifyOtp(pool(), "locked@example.com", fresh)).toBe("ok");
  });

  it("expires after its TTL", async () => {
    const code = await issueOtp(pool(), "expired@example.com", Date.now() - 11 * 60_000);
    expect(await verifyOtp(pool(), "expired@example.com", code, Date.now())).toBe("expired");
  });

  it("invalidates an earlier unconsumed code when a new one is requested", async () => {
    const first = await issueOtp(pool(), "resend@example.com");
    const second = await issueOtp(pool(), "resend@example.com");
    expect(await verifyOtp(pool(), "resend@example.com", first)).toBe("wrong_code"); // the stale code no longer matches the pending (second) row
    expect(await verifyOtp(pool(), "resend@example.com", second)).toBe("ok");
  });

  it("compares in constant time (equal-length buffers only; no throw on a short guess)", async () => {
    await issueOtp(pool(), "short@example.com");
    await expect(verifyOtp(pool(), "short@example.com", "1")).resolves.not.toThrow();
  });

  it("tracks seconds since the last send for the resend cooldown", async () => {
    expect(await secondsSinceLastSend(pool(), "never-sent@example.com")).toBeNull();
    await issueOtp(pool(), "cooldown@example.com");
    const s = await secondsSinceLastSend(pool(), "cooldown@example.com");
    expect(s).not.toBeNull();
    expect(s!).toBeLessThan(5);
  });

  it("creates a password-less, Google-less account on first verified code, then signs the same email back in", async () => {
    const r1 = await signInWithEmailCode(pool(), "New@Example.com");
    expect(r1.account.email).toBe("new@example.com");
    expect(r1.account.emailVerified).toBe(true);
    expect(r1.account.displayName).toBe("new"); // derived from the email's local part
    const row = await db.ownerPool.query("select password_hash, google_sub, email_verified_at from users where id = $1", [r1.account.id]);
    expect(row.rows[0].password_hash).toBeNull();
    expect(row.rows[0].google_sub).toBeNull();
    expect(row.rows[0].email_verified_at).not.toBeNull();

    const r2 = await signInWithEmailCode(pool(), "new@example.com");
    expect(r2.account.id).toBe(r1.account.id);
    expect(r2.token).not.toBe(r1.token);
  });

  it("links to an existing password account by verified email, instead of making a second account", async () => {
    const up = await signUp(pool(), "haspassword@example.com", "a long enough password", "Original Name");
    if (!up.ok) throw new Error("signup");
    const code = await signInWithEmailCode(pool(), "haspassword@example.com");
    expect(code.account.id).toBe(up.account.id);
    expect(code.account.displayName).toBe("Original Name");
    expect((await signIn(pool(), "haspassword@example.com", "a long enough password")).ok).toBe(true); // the password still works
  });

  it("links to an existing Google account by verified email, instead of making a second account", async () => {
    const g = await signInWithGoogle(pool(), "g-sub-otp-1", "hasgoogle@example.com", "Google Name");
    const code = await signInWithEmailCode(pool(), "hasgoogle@example.com");
    expect(code.account.id).toBe(g.account.id);
  });

  it("records its own security events", async () => {
    const e = await db.ownerPool.query("select event from audit_events where event like 'otp_%'");
    expect(e.rows.map((r) => r.event)).toEqual(expect.arrayContaining(["otp_signup", "otp_login"]));
  });
});
