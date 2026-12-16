import "server-only";
import { EMAIL, signInWithEmailCode } from "../auth/accounts";
import { issueOtp, otpConfigured, secondsSinceLastSend, verifyOtp, type VerifyOtpResult } from "../auth/otp";
import { databaseConfigured, getAuthPool } from "../db/scope";
import { checkRequest, clientIp, fail, json, readJson, sessionCookie, guard } from "../http";
import { mailConfigured } from "../mail/mailer";
import { sendMail } from "../mail/send";
import { otpEmail } from "../mail/templates";
import { hit } from "../rate-limit";

/** Email sign-in by one-time code (M-OTP). The Next.js route files are one-line wrappers so these can be tested without a server. */

const noBackend = () => fail(503, "backend_not_configured", "No database is configured for this server.");
const SEND_COOLDOWN_S = 60;

const VERIFY_MESSAGE: Record<Exclude<VerifyOtpResult, "ok">, string> = {
  wrong_code: "That code is incorrect.",
  expired: "That code has expired. Request a new one.",
  too_many_attempts: "Too many incorrect attempts. Request a new code.",
  none_pending: "Request a new code.",
};

function readEmail(body: unknown): string | null {
  const email = String((body as Record<string, unknown>)?.email ?? "").trim().toLowerCase();
  return EMAIL.test(email) && email.length <= 320 ? email : null;
}

/**
 * Sends (or re-sends) a 6-digit code. Always behaves the same whether or not the address has an account, so the form cannot be
 * used to discover registered emails: the account itself is only looked up later, at verify time.
 */
async function handleOtpSendImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request, { body: true });
  if (denied) return denied;
  if (!databaseConfigured()) return noBackend();
  if (!otpConfigured()) return fail(503, "otp_not_configured", "Email sign-in codes are not set up on this server.");
  const pool = getAuthPool();
  const body = await readJson(request, 1024);
  if (body instanceof Response) return body;
  const email = readEmail(body);
  if (!email) return fail(400, "invalid_email", "Enter a valid email address.");

  const byIp = await hit(pool, `otp:send:ip:${clientIp(request)}`, 3600_000, 5);
  const byEmail = await hit(pool, `otp:send:email:${email}`, 3600_000, 5);
  if (!byIp.allowed || !byEmail.allowed) return fail(429, "rate_limited", "Too many requests. Try again later.", { "retry-after": String(Math.max(byIp.retryAfterSeconds, byEmail.retryAfterSeconds)) });
  const sinceLast = await secondsSinceLastSend(pool, email);
  if (sinceLast !== null && sinceLast < SEND_COOLDOWN_S) return fail(429, "rate_limited", "Wait a moment before requesting another code.", { "retry-after": String(SEND_COOLDOWN_S - sinceLast) });

  const code = await issueOtp(pool, email);
  let sent = false;
  if (mailConfigured()) sent = (await sendMail(pool, otpEmail(email, code))).ok;
  return json(200, { ok: true, sent });
}

/** Verifies the code, then signs in (creating the account on first use). No session needed beforehand: the code is the proof. */
async function handleOtpVerifyImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request, { body: true });
  if (denied) return denied;
  if (!databaseConfigured()) return noBackend();
  const pool = getAuthPool();
  const body = await readJson(request, 1024);
  if (body instanceof Response) return body;
  const b = body as Record<string, unknown>;
  const email = readEmail(body);
  const code = typeof b.code === "string" ? b.code.trim() : "";
  if (!email || !/^\d{6}$/.test(code)) return fail(400, "bad_request", "Enter the 6-digit code.");

  const byIp = await hit(pool, `otp:verify:ip:${clientIp(request)}`, 600_000, 30);
  if (!byIp.allowed) return fail(429, "rate_limited", "Too many attempts. Try again later.", { "retry-after": String(byIp.retryAfterSeconds) });

  const result = await verifyOtp(pool, email, code);
  if (result !== "ok") return fail(result === "too_many_attempts" ? 429 : 400, result, VERIFY_MESSAGE[result]);

  const displayName = typeof b.displayName === "string" ? b.displayName : "";
  const r = await signInWithEmailCode(pool, email, displayName);
  return json(200, { account: r.account }, { "set-cookie": sessionCookie(request, r.token, r.expiresAt) });
}

export const handleOtpSend = guard(handleOtpSendImpl);
export const handleOtpVerify = guard(handleOtpVerifyImpl);
