import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleMe, handleResetConfirm, handleResetRequest, handleSignIn, handleSignUp } from "../../lib/server/routes/auth";
import { closePools } from "../../lib/server/db/scope";
import { createMemoryMailer, setMailer } from "../../lib/server/mail/mailer";
import { deriveClientKey, CLIENT_KDF } from "../../lib/store/client-kdf";
import { createTestDb, dbEnabled, type TestDb } from "./harness";

const HOST = "localhost:3000";
let db: TestDb;
const mail = createMemoryMailer();
const post = (path: string, body: unknown, ip = "5.5.5.5") => new Request(`http://${HOST}${path}`, { method: "POST", headers: { host: HOST, "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) });
const key = (email: string, pw: string) => deriveClientKey(email, pw, 2000); // fewer iterations only to keep the test quick
const withKdf = async (email: string, pw: string) => ({ email, password: await key(email, pw), kdf: CLIENT_KDF });

describe.skipIf(!dbEnabled)("client-side stretch mode (SCHOLARA_AUTH_MODE=client)", () => {
  beforeAll(async () => {
    process.env.SCHOLARA_AUTH_MODE = "client";
    db = await createTestDb();
    const u = (role: string) => { const x = new URL(db.ownerUrl); x.username = role; return x.toString(); };
    process.env.SCHOLARA_DATABASE_URL_APP = u("scholara_app");
    process.env.SCHOLARA_DATABASE_URL_AUTH = u("scholara_auth");
    setMailer(mail);
  });
  afterAll(async () => { delete process.env.SCHOLARA_AUTH_MODE; setMailer(undefined); await closePools(); await db?.drop(); });

  it("advertises the mode, signs up and signs in with the stretched key, and stores only a salted HMAC", async () => {
    const me = await (await handleMe(new Request(`http://${HOST}/api/auth/me`, { headers: { host: HOST } }))).json();
    expect(me.authMode).toBe("client");
    expect((await handleSignUp(post("/api/auth/signup", await withKdf("c@example.com", "a long enough password")))).status).toBe(201);
    const stored = (await db.ownerPool.query("select password_hash from users where email = 'c@example.com'")).rows[0].password_hash as string;
    expect(stored.startsWith("ck1$")).toBe(true);
    expect(stored).not.toContain("a long enough password");
    expect((await handleSignIn(post("/api/auth/signin", await withKdf("c@example.com", "a long enough password")))).status).toBe(200);
    expect((await handleSignIn(post("/api/auth/signin", await withKdf("c@example.com", "another long password")))).status).toBe(401);
  });
  it("refuses a raw password, a wrong label and a malformed key", async () => {
    for (const body of [{ email: "d@example.com", password: "a long enough password" }, { email: "d@example.com", password: await key("d@example.com", "x".repeat(12)), kdf: "pbkdf2-sha256:1" }, { email: "d@example.com", password: "short", kdf: CLIENT_KDF }]) {
      const r = await handleSignUp(post("/api/auth/signup", body));
      expect(r.status).toBe(400);
    }
  });
  it("the server's share of sign-in is tiny (well inside a 10 ms CPU budget), unlike scrypt", async () => {
    const body = await withKdf("c@example.com", "a long enough password");
    await handleSignIn(post("/api/auth/signin", body, "6.6.6.1")); // warm up
    const t = process.cpuUsage();
    for (let i = 0; i < 20; i++) await handleSignIn(post("/api/auth/signin", body, `6.6.7.${i}`));
    const cpuMsEach = (process.cpuUsage(t).user + process.cpuUsage(t).system) / 1000 / 20;
    console.log(`client-mode sign-in server CPU ≈ ${cpuMsEach.toFixed(2)} ms per request (includes request parsing and the database round trips' client work)`);
    expect(cpuMsEach).toBeLessThan(10);
  });
  it("password reset works with the stretched key, using the address from the link", async () => {
    await db.ownerPool.query("delete from rate_limits"); // the timing test above used up the per-address sign-in allowance
    mail.outbox.length = 0;
    await handleResetRequest(post("/api/auth/reset/request", { email: "c@example.com" }));
    const text = mail.outbox[0].text;
    const token = text.match(/#reset=([A-Za-z0-9_-]+)/)![1];
    expect(text).toContain("&email=c%40example.com");
    expect((await handleResetConfirm(post("/api/auth/reset/confirm", { token, password: "raw password is refused here" }))).status).toBe(400); // and does not burn the token
    expect((await handleResetConfirm(post("/api/auth/reset/confirm", { token, ...(await withKdf("c@example.com", "a brand new password")) }))).status).toBe(200);
    expect((await handleSignIn(post("/api/auth/signin", await withKdf("c@example.com", "a long enough password"), "8.8.8.1"))).status).toBe(401);
    expect((await handleSignIn(post("/api/auth/signin", await withKdf("c@example.com", "a brand new password"), "8.8.8.2"))).status).toBe(200);
  });
});
