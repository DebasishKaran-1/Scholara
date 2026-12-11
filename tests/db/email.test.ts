import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handleMe, handleResetConfirm, handleResetRequest, handleSignIn, handleSignUp, handleVerifyConfirm, handleVerifyRequest } from "../../lib/server/routes/auth";
import { closePools } from "../../lib/server/db/scope";
import { createMemoryMailer, createResendMailer, disabledMailer, setMailer } from "../../lib/server/mail/mailer";
import { createTestDb, dbEnabled, type TestDb } from "./harness";

const HOST = "localhost:3000";
let db: TestDb;
const mail = createMemoryMailer();
const rq = (path: string, init: { body?: unknown; cookie?: string; ip?: string } = {}) =>
  new Request(`http://${HOST}${path}`, { method: "POST", headers: { host: HOST, "content-type": "application/json", ...(init.cookie ? { cookie: init.cookie } : {}), "x-forwarded-for": init.ip ?? "7.7.7.7" }, body: JSON.stringify(init.body ?? {}) });
const cookieOf = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0];
const tokenIn = (m: { text: string }, kind: string) => m.text.match(new RegExp(`#${kind}=([A-Za-z0-9_-]+)`))![1];
const signup = (email: string, ip = "7.7.7.7") => handleSignUp(rq("/api/auth/signup", { body: { email, password: "a long enough password" }, ip }));
const PW = "a long enough password";

describe.skipIf(!dbEnabled)("email verification and password reset", () => {
  beforeAll(async () => {
    db = await createTestDb();
    const u = (role: string) => { const x = new URL(db.ownerUrl); x.username = role; return x.toString(); };
    process.env.SCHOLARA_DATABASE_URL_APP = u("scholara_app");
    process.env.SCHOLARA_DATABASE_URL_AUTH = u("scholara_auth");
  });
  beforeEach(async () => { mail.outbox.length = 0; setMailer(mail); await db.ownerPool.query("delete from rate_limits"); });
  afterAll(async () => { setMailer(undefined); await closePools(); await db?.drop(); });

  it("sign-up sends a verification email and the account starts unverified", async () => {
    const r = await signup("a@example.com");
    expect(r.status).toBe(201);
    expect((await r.json()).emailSent).toBe(true);
    expect(mail.outbox).toHaveLength(1);
    expect(mail.outbox[0].to).toBe("a@example.com");
    const me = await (await handleMe(new Request(`http://${HOST}/api/auth/me`, { headers: { host: HOST, cookie: cookieOf(r) } }))).json();
    expect(me.account.emailVerified).toBe(false);
    expect(me.mail).toBe(true);
  });
  it("the token verifies once, then is spent; the database never holds it in the clear", async () => {
    await signup("v@example.com");
    const token = tokenIn(mail.outbox[0], "verify");
    expect((await db.ownerPool.query("select count(*)::int n from email_tokens where token_hash = $1", [token])).rows[0].n).toBe(0);
    expect((await handleVerifyConfirm(rq("/api/auth/verify/confirm", { body: { token } }))).status).toBe(200);
    expect((await db.ownerPool.query("select email_verified_at from users where email = 'v@example.com'")).rows[0].email_verified_at).not.toBeNull();
    const again = await handleVerifyConfirm(rq("/api/auth/verify/confirm", { body: { token } }));
    expect(again.status).toBe(400);
    expect((await again.json()).error.code).toBe("invalid_token");
  });
  it("an expired token is refused", async () => {
    await signup("e@example.com");
    await db.ownerPool.query("update email_tokens set expires_at = 1 where user_id = (select id from users where email = 'e@example.com')");
    expect((await handleVerifyConfirm(rq("/api/auth/verify/confirm", { body: { token: tokenIn(mail.outbox[0], "verify") } }))).status).toBe(400);
  });
  it("re-sending cancels the earlier link; garbage and wrong-purpose tokens fail", async () => {
    const r = await signup("r@example.com");
    const cookie = cookieOf(r);
    const first = tokenIn(mail.outbox[0], "verify");
    expect((await handleVerifyRequest(rq("/api/auth/verify/request", { cookie }))).status).toBe(200);
    const second = tokenIn(mail.outbox[1], "verify");
    expect((await handleVerifyConfirm(rq("/api/auth/verify/confirm", { body: { token: first } }))).status).toBe(400);
    expect((await handleVerifyConfirm(rq("/api/auth/verify/confirm", { body: { token: "x".repeat(43) } }))).status).toBe(400);
    expect((await handleResetConfirm(rq("/api/auth/reset/confirm", { body: { token: second, password: PW + "!" } }))).status).toBe(400); // a verify token is not a reset token
    expect((await handleVerifyConfirm(rq("/api/auth/verify/confirm", { body: { token: second } }))).status).toBe(200);
    expect((await (await handleVerifyRequest(rq("/api/auth/verify/request", { cookie }))).json()).alreadyVerified).toBe(true);
    expect((await handleVerifyRequest(rq("/api/auth/verify/request"))).status).toBe(401);
  });
  it("resending verification is rate limited per account", async () => {
    const cookie = cookieOf(await signup("l@example.com"));
    let last = 200;
    for (let i = 0; i < 7; i++) last = (await handleVerifyRequest(rq("/api/auth/verify/request", { cookie }))).status;
    expect(last).toBe(429);
  });
  it("password reset: a known and an unknown address get the same answer; only the known one gets mail", async () => {
    await signup("p@example.com");
    mail.outbox.length = 0;
    const known = await handleResetRequest(rq("/api/auth/reset/request", { body: { email: "P@example.com" } }));
    const unknown = await handleResetRequest(rq("/api/auth/reset/request", { body: { email: "nobody@example.com" } }));
    expect(known.status).toBe(200);
    expect(await known.json()).toEqual(await unknown.json());
    expect(mail.outbox.map((m) => m.to)).toEqual(["p@example.com"]);
  });
  it("reset confirm: sets the password, ends every session, is single use, and notifies the owner", async () => {
    const first = await signup("q@example.com");
    const oldCookie = cookieOf(first);
    mail.outbox.length = 0;
    await handleResetRequest(rq("/api/auth/reset/request", { body: { email: "q@example.com" } }));
    const token = tokenIn(mail.outbox[0], "reset");
    expect((await handleResetConfirm(rq("/api/auth/reset/confirm", { body: { token, password: "short" } }))).status).toBe(400); // a weak password does not spend the token
    const ok = await handleResetConfirm(rq("/api/auth/reset/confirm", { body: { token, password: "a brand new password" } }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("set-cookie")).toMatch(/Max-Age=0/);
    expect((await handleMe(new Request(`http://${HOST}/api/auth/me`, { headers: { host: HOST, cookie: oldCookie } }))).status).toBe(200);
    expect((await (await handleMe(new Request(`http://${HOST}/api/auth/me`, { headers: { host: HOST, cookie: oldCookie } }))).json()).account).toBeNull();
    expect((await handleSignIn(rq("/api/auth/signin", { body: { email: "q@example.com", password: PW } }))).status).toBe(401);
    expect((await handleSignIn(rq("/api/auth/signin", { body: { email: "q@example.com", password: "a brand new password" } }))).status).toBe(200);
    expect((await handleResetConfirm(rq("/api/auth/reset/confirm", { body: { token, password: "yet another password" } }))).status).toBe(400);
    expect(mail.outbox.some((m) => /password was changed/i.test(m.subject))).toBe(true);
  });
  it("reset requests are limited per address and per source", async () => {
    await signup("s@example.com");
    let last = 200;
    for (let i = 0; i < 5; i++) last = (await handleResetRequest(rq("/api/auth/reset/request", { body: { email: "s@example.com" }, ip: `1.1.1.${i}` }))).status;
    expect(last).toBe(429);
  });
  it("with no mail provider: sign-up works, reset says email is unavailable, nothing throws", async () => {
    setMailer(disabledMailer);
    const r = await signup("n@example.com");
    expect(r.status).toBe(201);
    expect((await r.json()).emailSent).toBe(false);
    const reset = await handleResetRequest(rq("/api/auth/reset/request", { body: { email: "n@example.com" } }));
    expect(reset.status).toBe(503);
    expect((await reset.json()).error.code).toBe("email_not_configured");
    const cookie = cookieOf(await handleSignIn(rq("/api/auth/signin", { body: { email: "n@example.com", password: PW } })));
    expect((await handleVerifyRequest(rq("/api/auth/verify/request", { cookie }))).status).toBe(503);
  });
  it("a failing provider never breaks sign-up, and the free-tier cap stops sending", async () => {
    process.env.SCHOLARA_MAIL_DAILY_MAX = "2";
    try {
      let calls = 0;
      setMailer(createResendMailer({ apiKey: "k", from: "x@example.com", fetchFn: (async () => { calls++; return new Response("{}", { status: 500 }); }) as never }));
      expect((await (await signup("f1@example.com")).json()).emailSent).toBe(false);
      const c = cookieOf(await handleSignIn(rq("/api/auth/signin", { body: { email: "f1@example.com", password: PW } })));
      expect((await handleVerifyRequest(rq("/api/auth/verify/request", { cookie: c }))).status).toBe(502);
      expect(calls).toBe(2);
      const capped = await handleVerifyRequest(rq("/api/auth/verify/request", { cookie: c }));
      expect(capped.status).toBe(429);
      expect(calls).toBe(2); // the cap held: no third call reached the provider
    } finally { delete process.env.SCHOLARA_MAIL_DAILY_MAX; }
  });
});
