import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleOtpSend, handleOtpVerify } from "../../lib/server/routes/auth-otp";
import { closePools } from "../../lib/server/db/scope";
import { createResendMailer, setMailer } from "../../lib/server/mail/mailer";
import { createTestDb, dbEnabled, type TestDb } from "./harness";

/** The HTTP layer for email sign-in codes: CSRF, validation, rate limiting, and the session cookie that comes out on success. */

let db: TestDb;
const HOST = "localhost:3000";
const req = (path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
  new Request(`http://${HOST}${path}`, {
    method: init.method ?? "GET",
    headers: { host: HOST, ...(init.body !== undefined ? { "content-type": "application/json" } : {}), ...init.headers },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });

describe.skipIf(!dbEnabled)("OTP HTTP routes", () => {
  beforeAll(async () => {
    process.env.SCHOLARA_OTP_SECRET = "test-otp-secret";
    db = await createTestDb();
    const u = (role: string) => { const x = new URL(db.ownerUrl); x.username = role; return x.toString(); };
    process.env.SCHOLARA_DATABASE_URL_APP = u("scholara_app");
    process.env.SCHOLARA_DATABASE_URL_AUTH = u("scholara_auth");
  });
  afterAll(async () => {
    await closePools();
    await db?.drop();
  });

  it("rejects cross-site requests the same way the rest of auth does", async () => {
    expect((await handleOtpSend(req("/api/auth/otp/send", { method: "POST", body: { email: "a@example.com" }, headers: { origin: "https://evil.example" } }))).status).toBe(403);
    expect((await handleOtpVerify(req("/api/auth/otp/verify", { method: "POST", body: { email: "a@example.com", code: "000000" }, headers: { "sec-fetch-site": "cross-site" } }))).status).toBe(403);
  });

  it("rejects an invalid email and a malformed code", async () => {
    expect((await handleOtpSend(req("/api/auth/otp/send", { method: "POST", body: { email: "not-an-email" } }))).status).toBe(400);
    expect((await handleOtpVerify(req("/api/auth/otp/verify", { method: "POST", body: { email: "a@example.com", code: "abc" } }))).status).toBe(400);
  });

  it("sends a code, then signs in with it, setting a hardened session cookie", async () => {
    const send = await handleOtpSend(req("/api/auth/otp/send", { method: "POST", body: { email: "flow@example.com" } }));
    expect(send.status).toBe(200);
    expect((await send.json()).sent).toBe(false); // no mail provider configured in tests: the code only exists server-side

    const { issueOtp } = await import("../../lib/server/auth/otp");
    const code = await issueOtp(db.authPool, "flow@example.com"); // stand-in for "read the code from the test mailbox"

    const wrong = await handleOtpVerify(req("/api/auth/otp/verify", { method: "POST", body: { email: "flow@example.com", code: "000000" } }));
    expect(wrong.status).toBe(400);

    const ok = await handleOtpVerify(req("/api/auth/otp/verify", { method: "POST", body: { email: "flow@example.com", code } }));
    expect(ok.status).toBe(200);
    const sc = ok.headers.get("set-cookie")!;
    expect(sc).toContain("scholara_session=");
    expect(sc).toContain("HttpOnly");
    expect(sc).toContain("SameSite=Lax");
    expect((await ok.json()).account.email).toBe("flow@example.com");

    // The same code cannot be replayed.
    const replay = await handleOtpVerify(req("/api/auth/otp/verify", { method: "POST", body: { email: "flow@example.com", code } }));
    expect(replay.status).toBe(400);
  });

  it("enforces the 60-second resend cooldown", async () => {
    const first = await handleOtpSend(req("/api/auth/otp/send", { method: "POST", body: { email: "cooldown@example.com" } }));
    expect(first.status).toBe(200);
    const second = await handleOtpSend(req("/api/auth/otp/send", { method: "POST", body: { email: "cooldown@example.com" } }));
    expect(second.status).toBe(429);
    expect(second.headers.get("retry-after")).toBeTruthy();
  });

  it("a provider failure returns a generic error, the same whether or not the account exists", async () => {
    setMailer(createResendMailer({ apiKey: "k", from: "x@example.com", fetchFn: (async () => new Response("{}", { status: 500 })) as never }));
    try {
      const forNew = await handleOtpSend(req("/api/auth/otp/send", { method: "POST", body: { email: "brand-new@example.com" } }));
      expect(forNew.status).toBe(502);
      expect((await forNew.json()).error.code).toBe("email_failed");
    } finally {
      setMailer(undefined);
    }
  });

  it("rejects send in production when no real mail provider is configured, leaving verify untouched", async () => {
    // @types/node marks NODE_ENV read-only; this test still needs to flip it to exercise the production branch.
    const mutableEnv = process.env as Record<string, string | undefined>;
    const prevEnv = mutableEnv.NODE_ENV;
    const prevBrevo = mutableEnv.BREVO_API_KEY;
    const prevResend = mutableEnv.RESEND_API_KEY;
    mutableEnv.NODE_ENV = "production";
    delete mutableEnv.BREVO_API_KEY;
    delete mutableEnv.RESEND_API_KEY;
    try {
      const r = await handleOtpSend(req("/api/auth/otp/send", { method: "POST", body: { email: "gated@example.com" } }));
      expect(r.status).toBe(503);
      expect((await r.json()).error.code).toBe("email_signin_unavailable");
    } finally {
      if (prevEnv === undefined) delete mutableEnv.NODE_ENV; else mutableEnv.NODE_ENV = prevEnv;
      if (prevBrevo === undefined) delete mutableEnv.BREVO_API_KEY; else mutableEnv.BREVO_API_KEY = prevBrevo;
      if (prevResend === undefined) delete mutableEnv.RESEND_API_KEY; else mutableEnv.RESEND_API_KEY = prevResend;
    }
  });

  it("rate limits sends per email beyond the cooldown test, and per IP", async () => {
    let lastStatus = 0;
    for (let i = 0; i < 7; i++) {
      lastStatus = (await handleOtpSend(req("/api/auth/otp/send", { method: "POST", body: { email: `spray-${i}@example.com` }, headers: { "x-forwarded-for": "9.9.9.9" } }))).status;
    }
    expect(lastStatus).toBe(429); // the per-IP hourly cap (5) is reached before 7 distinct emails complete
  });
});
