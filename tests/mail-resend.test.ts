import { afterEach, describe, expect, it } from "vitest";
import { createBrevoMailer, createMemoryMailer, createResendMailer, emailSignInAvailable } from "../lib/server/mail/mailer";
import { passwordChangedEmail, resetEmail, verifyEmail } from "../lib/server/mail/templates";

const msg = { to: "a@example.com", subject: "S", text: "t", html: "<p>t</p>" };
const reply = (status: number) => async () => new Response("{}", { status });

describe("Resend mailer (no network: fetch is replaced)", () => {
  it("posts one JSON request with the key in the Authorization header only", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const m = createResendMailer({ apiKey: "re_test_key", from: "Scholara <noreply@example.com>", fetchFn: async (url, init) => { seen = { url: String(url), init: init! }; return new Response("{}", { status: 200 }); } });
    expect(await m.send(msg)).toEqual({ ok: true });
    expect(seen!.url).toBe("https://api.resend.com/emails");
    expect((seen!.init.headers as Record<string, string>).authorization).toBe("Bearer re_test_key");
    const body = JSON.parse(String(seen!.init.body));
    expect(body).toMatchObject({ from: "Scholara <noreply@example.com>", to: ["a@example.com"], subject: "S" });
    expect(JSON.stringify(body)).not.toContain("re_test_key");
  });
  it("maps provider failures to safe reasons that never contain the key", async () => {
    const mk = (f: typeof fetch) => createResendMailer({ apiKey: "re_secret", from: "x@example.com", fetchFn: f });
    expect(await mk(reply(422) as never).send(msg)).toEqual({ ok: false, reason: "rejected" });
    expect(await mk(reply(403) as never).send(msg)).toEqual({ ok: false, reason: "rejected" });
    expect(await mk(reply(429) as never).send(msg)).toEqual({ ok: false, reason: "unavailable" });
    expect(await mk(reply(503) as never).send(msg)).toEqual({ ok: false, reason: "unavailable" });
    const down = await mk((async () => { throw new Error("connect ECONNREFUSED re_secret"); }) as never).send(msg);
    expect(down).toEqual({ ok: false, reason: "unavailable" });
    expect(JSON.stringify(down)).not.toContain("re_secret");
  });
  it("the memory mailer records messages and sends nothing", async () => {
    const m = createMemoryMailer();
    await m.send(msg);
    expect(m.outbox).toEqual([msg]);
  });
});

describe("Brevo mailer (no network: fetch is replaced)", () => {
  it("posts one JSON request with the key in the api-key header only", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const m = createBrevoMailer({ apiKey: "xkeysib-test", from: "noreply@example.com", fetchFn: async (url, init) => { seen = { url: String(url), init: init! }; return new Response("{}", { status: 201 }); } });
    expect(await m.send(msg)).toEqual({ ok: true });
    expect(seen!.url).toBe("https://api.brevo.com/v3/smtp/email");
    expect((seen!.init.headers as Record<string, string>)["api-key"]).toBe("xkeysib-test");
    const body = JSON.parse(String(seen!.init.body));
    expect(body).toMatchObject({ sender: { email: "noreply@example.com" }, to: [{ email: "a@example.com" }], subject: "S", textContent: "t", htmlContent: "<p>t</p>" });
    expect(JSON.stringify(body)).not.toContain("xkeysib-test");
  });
  it("maps provider failures to safe reasons that never contain the key", async () => {
    const mk = (f: typeof fetch) => createBrevoMailer({ apiKey: "xkeysib-secret", from: "x@example.com", fetchFn: f });
    expect(await mk(reply(400) as never).send(msg)).toEqual({ ok: false, reason: "rejected" });
    expect(await mk(reply(401) as never).send(msg)).toEqual({ ok: false, reason: "rejected" });
    expect(await mk(reply(429) as never).send(msg)).toEqual({ ok: false, reason: "unavailable" });
    expect(await mk(reply(503) as never).send(msg)).toEqual({ ok: false, reason: "unavailable" });
    const down = await mk((async () => { throw new Error("connect ECONNREFUSED xkeysib-secret"); }) as never).send(msg);
    expect(down).toEqual({ ok: false, reason: "unavailable" });
    expect(JSON.stringify(down)).not.toContain("xkeysib-secret");
  });
});

describe("emailSignInAvailable", () => {
  const ENV_KEYS = ["NODE_ENV", "BREVO_API_KEY", "EMAIL_FROM", "RESEND_API_KEY", "SCHOLARA_MAIL_FROM"] as const;
  const saved: Record<string, string | undefined> = {};
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  // @types/node marks NODE_ENV read-only; tests still need to flip it to exercise the production branch.
  const mutableEnv = process.env as Record<string, string | undefined>;
  afterEach(() => {
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete mutableEnv[k]; else mutableEnv[k] = saved[k]; }
  });

  it("is always available outside production, provider or not", () => {
    mutableEnv.NODE_ENV = "development";
    delete process.env.BREVO_API_KEY;
    delete process.env.EMAIL_FROM;
    delete process.env.RESEND_API_KEY;
    delete process.env.SCHOLARA_MAIL_FROM;
    expect(emailSignInAvailable()).toBe(true);
  });

  it("is hidden in production with no real provider configured", () => {
    mutableEnv.NODE_ENV = "production";
    delete process.env.BREVO_API_KEY;
    delete process.env.EMAIL_FROM;
    delete process.env.RESEND_API_KEY;
    delete process.env.SCHOLARA_MAIL_FROM;
    expect(emailSignInAvailable()).toBe(false);
  });

  it("is available in production once Brevo or Resend is fully configured", () => {
    mutableEnv.NODE_ENV = "production";
    process.env.BREVO_API_KEY = "xkeysib-x";
    process.env.EMAIL_FROM = "noreply@example.com";
    delete process.env.RESEND_API_KEY;
    delete process.env.SCHOLARA_MAIL_FROM;
    expect(emailSignInAvailable()).toBe(true);

    delete process.env.BREVO_API_KEY;
    delete process.env.EMAIL_FROM;
    process.env.RESEND_API_KEY = "re_x";
    process.env.SCHOLARA_MAIL_FROM = "noreply@example.com";
    expect(emailSignInAvailable()).toBe(true);
  });

  it("stays hidden in production when a provider key is set without its matching from-address", () => {
    mutableEnv.NODE_ENV = "production";
    process.env.BREVO_API_KEY = "xkeysib-x";
    delete process.env.EMAIL_FROM;
    delete process.env.RESEND_API_KEY;
    delete process.env.SCHOLARA_MAIL_FROM;
    expect(emailSignInAvailable()).toBe(false);
  });
});

describe("email templates", () => {
  it("put the token in the URL fragment, once, and escape HTML", () => {
    const v = verifyEmail("a@example.com", "https://app.example", "TOKEN123");
    expect(v.text).toContain("https://app.example/#verify=TOKEN123");
    expect(v.html).toContain('href="https://app.example/#verify=TOKEN123"');
    expect(resetEmail("a@example.com", "https://app.example", "T").text).toContain("/#reset=T");
    expect(passwordChangedEmail("a@example.com").text).not.toMatch(/#(verify|reset)=/);
    expect(verifyEmail("a@example.com", 'https://x"><script>', "T").html).not.toContain("<script>");
  });
});
