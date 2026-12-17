import "server-only";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Outgoing email behind a replaceable interface (roadmap: mailer). Resend is the chosen provider; nothing else in the app knows
 * that. The API key is read from the environment on the server only. When no provider is configured, `send` reports
 * "not_configured" and callers degrade safely (sign-up still works; reset says email is unavailable). Tests use the memory mailer,
 * so no real email is ever sent from an automated run.
 */

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}
export type MailResult = { ok: true } | { ok: false; reason: "not_configured" | "limit" | "rejected" | "unavailable" };
export interface Mailer {
  readonly kind: "brevo" | "resend" | "memory" | "console" | "file" | "disabled";
  send(m: MailMessage): Promise<MailResult>;
}

export const disabledMailer: Mailer = { kind: "disabled", async send() { return { ok: false, reason: "not_configured" }; } };

/** Keeps messages in a list. For tests. */
export function createMemoryMailer(): Mailer & { outbox: MailMessage[] } {
  const outbox: MailMessage[] = [];
  return { kind: "memory", outbox, async send(m) { outbox.push(m); return { ok: true }; } };
}

/** Prints messages to the server log instead of sending them. Development only, enabled by SCHOLARA_MAIL_MODE=console. Tokens appear in the log. */
export const consoleMailer: Mailer = { kind: "console", async send(m) { console.log(`[mail:console] to=${m.to} subject=${m.subject}\n${m.text}`); return { ok: true }; } };

export interface ResendOptions {
  apiKey: string;
  from: string;
  fetchFn?: typeof fetch;
  endpoint?: string;
}

/** Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email). No SDK dependency: one POST. */
export function createResendMailer(o: ResendOptions): Mailer {
  const f = o.fetchFn ?? fetch;
  return {
    kind: "resend",
    async send(m) {
      try {
        const res = await f(o.endpoint ?? "https://api.resend.com/emails", {
          method: "POST",
          headers: { authorization: `Bearer ${o.apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({ from: o.from, to: [m.to], subject: m.subject, text: m.text, html: m.html }),
          signal: AbortSignal.timeout(10_000),
        });
        if (res.ok) return { ok: true };
        // 4xx other than rate limiting means the message itself was refused (bad address, unverified domain); do not retry blindly.
        return { ok: false, reason: res.status === 429 || res.status >= 500 ? "unavailable" : "rejected" };
      } catch {
        return { ok: false, reason: "unavailable" };
      }
    },
  };
}

export interface BrevoOptions {
  apiKey: string;
  from: string;
  fetchFn?: typeof fetch;
  endpoint?: string;
}

/** Brevo's transactional email API (https://developers.brevo.com/reference/sendtransacemail). No SDK dependency: one POST. */
export function createBrevoMailer(o: BrevoOptions): Mailer {
  const f = o.fetchFn ?? fetch;
  return {
    kind: "brevo",
    async send(m) {
      try {
        const res = await f(o.endpoint ?? "https://api.brevo.com/v3/smtp/email", {
          method: "POST",
          headers: { "api-key": o.apiKey, accept: "application/json", "content-type": "application/json" },
          body: JSON.stringify({ sender: { email: o.from }, to: [{ email: m.to }], subject: m.subject, textContent: m.text, htmlContent: m.html }),
          signal: AbortSignal.timeout(10_000),
        });
        if (res.ok) return { ok: true };
        // 4xx other than rate limiting means the message itself was refused (bad address, unverified sender); do not retry blindly.
        return { ok: false, reason: res.status === 429 || res.status >= 500 ? "unavailable" : "rejected" };
      } catch {
        return { ok: false, reason: "unavailable" };
      }
    },
  };
}

/** Browser tests only: appends each message as a JSON line to SCHOLARA_MAIL_DIR/outbox.jsonl instead of sending. Never used when a Resend key is set. */
export function createFileMailer(dir: string): Mailer {
  return { kind: "file", async send(m) { mkdirSync(dir, { recursive: true }); appendFileSync(join(dir, "outbox.jsonl"), JSON.stringify(m) + "\n"); return { ok: true }; } };
}

let current: Mailer | undefined;
export function getMailer(): Mailer {
  if (current) return current;
  const brevoKey = process.env.BREVO_API_KEY?.trim();
  const brevoFrom = process.env.EMAIL_FROM?.trim();
  const key = process.env.RESEND_API_KEY?.trim();
  const from = process.env.SCHOLARA_MAIL_FROM?.trim();
  if (brevoKey && brevoFrom) current = createBrevoMailer({ apiKey: brevoKey, from: brevoFrom });
  else if (key && from) current = createResendMailer({ apiKey: key, from });
  else if (process.env.SCHOLARA_MAIL_MODE === "console" && process.env.NODE_ENV !== "production") current = consoleMailer;
  else if (process.env.SCHOLARA_MAIL_MODE === "file" && process.env.SCHOLARA_MAIL_DIR) current = createFileMailer(process.env.SCHOLARA_MAIL_DIR);
  else current = disabledMailer;
  return current;
}
export const setMailer = (m: Mailer | undefined): void => { current = m; };
export const mailConfigured = (): boolean => getMailer().kind !== "disabled";

/**
 * Whether the email/OTP sign-in path should be offered at all. In production this requires a real provider (Brevo or
 * Resend); the console/file fallback only exists for local testing, so it never counts here even though
 * `mailConfigured()` says yes for it. Outside production the path stays available either way, since the console
 * fallback keeps it testable without a key.
 */
export function emailSignInAvailable(): boolean {
  const brevoKey = process.env.BREVO_API_KEY?.trim();
  const brevoFrom = process.env.EMAIL_FROM?.trim();
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const resendFrom = process.env.SCHOLARA_MAIL_FROM?.trim();
  const realProvider = Boolean((brevoKey && brevoFrom) || (resendKey && resendFrom));
  return realProvider || process.env.NODE_ENV !== "production";
}

/** Public base URL used in links inside emails. */
export function appUrl(): string {
  return (process.env.SCHOLARA_APP_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
}
