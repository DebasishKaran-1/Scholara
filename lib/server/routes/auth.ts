import "server-only";
import { markEmailVerified, removeAccount, resetPassword, signIn, signOut, signOutEverywhere, signUp, userByEmail, SESSION_COOKIE, type AuthError } from "../auth/accounts";
import { authMode, CLIENT_KDF, isClientKey } from "../auth/password";
import { consumeToken, issueToken } from "../auth/tokens";
import { googleConfigured } from "../auth/google-oauth";
import { otpConfigured } from "../auth/otp";
import { appUrl, mailConfigured } from "../mail/mailer";
import { sendMail } from "../mail/send";
import { passwordChangedEmail, resetEmail, verifyEmail } from "../mail/templates";
import { databaseConfigured, getAuthPool } from "../db/scope";
import { checkRequest, clearedCookie, clientIp, cookieValue, fail, json, readJson, requireAccount, sessionCookie, guard } from "../http";
import { hit } from "../rate-limit";
import { getObjectStore, userPrefix } from "../objects/store";

/** Account route logic (roadmap 3.4, 3.12). The Next.js route files are one-line wrappers so these can be tested without a server. */

const MESSAGE: Record<AuthError, string> = {
  invalid_email: "Enter a valid email address.",
  weak_password: "Use a password of 10 to 200 characters.",
  email_taken: "An account with this email already exists.",
  bad_credentials: "The email or password is wrong.",
  locked: "Too many failed attempts. Try again in a few minutes.",
};
const STATUS: Record<AuthError, number> = { invalid_email: 400, weak_password: 400, email_taken: 409, bad_credentials: 401, locked: 429 };

const noBackend = () => fail(503, "backend_not_configured", "No database is configured for this server.");

async function credentials(request: Request): Promise<{ email: string; password: string; displayName: string } | Response> {
  const body = await readJson(request, 4096);
  if (body instanceof Response) return body;
  const b = body as Record<string, unknown>;
  if (typeof b?.email !== "string" || typeof b?.password !== "string" || b.email.length > 320) return fail(400, "bad_request", "Email and password are required.");
  if (authMode() === "client" && (b.kdf !== CLIENT_KDF || !isClientKey(b.password))) return fail(400, "bad_request", "This server expects the password to be prepared by the app. Reload the page and try again.");
  return { email: b.email, password: b.password, displayName: typeof b.displayName === "string" ? b.displayName : "" };
}

async function handleSignUpImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request, { body: true });
  if (denied) return denied;
  if (!databaseConfigured()) return noBackend();
  const pool = getAuthPool();
  const limit = await hit(pool, `signup:ip:${clientIp(request)}`, 3600_000, 10);
  if (!limit.allowed) return fail(429, "rate_limited", "Too many sign-ups from this address. Try again later.", { "retry-after": String(limit.retryAfterSeconds) });
  const c = await credentials(request);
  if (c instanceof Response) return c;
  const r = await signUp(pool, c.email, c.password, c.displayName);
  if (!r.ok) return fail(STATUS[r.error], r.error, MESSAGE[r.error]);
  // Best effort: a missing or failing mail provider never blocks sign-up.
  let emailSent = false;
  if (mailConfigured()) emailSent = (await sendMail(pool, verifyEmail(r.account.email, appUrl(), await issueToken(pool, r.account.id, "verify")))).ok;
  return json(201, { account: r.account, emailSent }, { "set-cookie": sessionCookie(request, r.token, r.expiresAt) });
}

async function handleSignInImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request, { body: true });
  if (denied) return denied;
  if (!databaseConfigured()) return noBackend();
  const pool = getAuthPool();
  const c = await credentials(request);
  if (c instanceof Response) return c;
  const byIp = await hit(pool, `signin:ip:${clientIp(request)}`, 600_000, 30);
  const byEmail = await hit(pool, `signin:email:${c.email.trim().toLowerCase()}`, 600_000, 15);
  if (!byIp.allowed || !byEmail.allowed) return fail(429, "rate_limited", "Too many attempts. Try again later.", { "retry-after": String(Math.max(byIp.retryAfterSeconds, byEmail.retryAfterSeconds)) });
  const r = await signIn(pool, c.email, c.password);
  if (!r.ok) return fail(STATUS[r.error], r.error, MESSAGE[r.error]);
  return json(200, { account: r.account }, { "set-cookie": sessionCookie(request, r.token, r.expiresAt) });
}

async function handleSignOutImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request);
  if (denied) return denied;
  if (databaseConfigured()) await signOut(getAuthPool(), cookieValue(request, SESSION_COOKIE));
  return json(200, { ok: true }, { "set-cookie": clearedCookie(request) });
}

async function handleSignOutAllImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request);
  if (denied) return denied;
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  await signOutEverywhere(getAuthPool(), s.account.id);
  return json(200, { ok: true }, { "set-cookie": clearedCookie(request) });
}

/** Who is signed in. 200 with `account: null` when nobody is, so the page can tell "local only" from "backend missing". */
async function handleMeImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request);
  if (denied) return denied;
  if (!databaseConfigured()) return json(200, { backend: false, account: null });
  const s = await requireAccount(request);
  if (s instanceof Response) return s.status === 401 ? json(200, { backend: true, account: null, mail: mailConfigured(), authMode: authMode(), google: googleConfigured(), otp: otpConfigured() }) : s;
  return json(200, { backend: true, account: s.account, mail: mailConfigured(), authMode: authMode(), google: googleConfigured(), otp: otpConfigured() });
}

/** Permanently deletes the account and every row it owns. Requires the password again. */
async function handleDeleteAccountImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request, { body: true });
  if (denied) return denied;
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  const body = await readJson(request, 4096);
  if (body instanceof Response) return body;
  const password = (body as Record<string, unknown>)?.password;
  if (typeof password !== "string") return fail(400, "bad_request", "Enter your password to delete the account.");
  if (authMode() === "client" && ((body as Record<string, unknown>).kdf !== CLIENT_KDF || !isClientKey(password))) return fail(400, "bad_request", "Reload the page and try again.");
  const pool = getAuthPool();
  const again = await signIn(pool, s.account.email, password);
  if (!again.ok) return fail(again.error === "locked" ? 429 : 401, again.error, MESSAGE[again.error]);
  await removeAccount(pool, s.account.id);
  await getObjectStore().deletePrefix(userPrefix(s.account.id)); // the files go with the account
  return json(200, { ok: true }, { "set-cookie": clearedCookie(request) });
}

const MAIL_FAIL: Record<string, string> = { not_configured: "Email is not set up on this server.", limit: "The server has reached its email allowance. Try again later.", rejected: "The email could not be sent.", unavailable: "The email service is unavailable. Try again later." };
const mailFail = (reason: string) => fail(reason === "not_configured" ? 503 : reason === "limit" ? 429 : 502, reason === "not_configured" ? "email_not_configured" : "email_failed", MAIL_FAIL[reason] ?? MAIL_FAIL.unavailable);

/** Sends (or re-sends) the verification email to the signed-in account. */
async function handleVerifyRequestImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request);
  if (denied) return denied;
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  if (s.account.emailVerified) return json(200, { ok: true, alreadyVerified: true });
  if (!mailConfigured()) return mailFail("not_configured");
  const pool = getAuthPool();
  const limit = await hit(pool, `verify:user:${s.account.id}`, 3600_000, 5);
  if (!limit.allowed) return fail(429, "rate_limited", "Too many requests. Try again later.", { "retry-after": String(limit.retryAfterSeconds) });
  const sent = await sendMail(pool, verifyEmail(s.account.email, appUrl(), await issueToken(pool, s.account.id, "verify")));
  return sent.ok ? json(200, { ok: true }) : mailFail(sent.reason);
}

/** Confirms an address from the token in the emailed link. No session needed: the token is the proof. */
async function handleVerifyConfirmImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request, { body: true });
  if (denied) return denied;
  if (!databaseConfigured()) return noBackend();
  const pool = getAuthPool();
  const limit = await hit(pool, `confirm:ip:${clientIp(request)}`, 3600_000, 30);
  if (!limit.allowed) return fail(429, "rate_limited", "Too many attempts. Try again later.", { "retry-after": String(limit.retryAfterSeconds) });
  const body = await readJson(request, 1024);
  if (body instanceof Response) return body;
  const userId = await consumeToken(pool, String((body as Record<string, unknown>)?.token ?? ""), "verify");
  if (!userId) return fail(400, "invalid_token", "This link is invalid, expired or already used. Request a new one.");
  await markEmailVerified(pool, userId);
  return json(200, { ok: true });
}

/** Starts a password reset. The answer never reveals whether the address has an account. */
async function handleResetRequestImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request, { body: true });
  if (denied) return denied;
  if (!databaseConfigured()) return noBackend();
  if (!mailConfigured()) return mailFail("not_configured");
  const pool = getAuthPool();
  const body = await readJson(request, 1024);
  if (body instanceof Response) return body;
  const email = String((body as Record<string, unknown>)?.email ?? "").trim().toLowerCase().slice(0, 320);
  const byIp = await hit(pool, `reset:ip:${clientIp(request)}`, 3600_000, 10);
  const byEmail = await hit(pool, `reset:email:${email}`, 3600_000, 3);
  if (!byIp.allowed || !byEmail.allowed) return fail(429, "rate_limited", "Too many requests. Try again later.", { "retry-after": String(Math.max(byIp.retryAfterSeconds, byEmail.retryAfterSeconds)) });
  const user = email ? await userByEmail(pool, email) : null;
  if (user) await sendMail(pool, resetEmail(user.email, appUrl(), await issueToken(pool, user.id, "reset")));
  return json(200, { ok: true });
}

/** Sets a new password from the emailed token, ends all sessions, and tells the owner by email. */
async function handleResetConfirmImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request, { body: true });
  if (denied) return denied;
  if (!databaseConfigured()) return noBackend();
  const pool = getAuthPool();
  const limit = await hit(pool, `confirm:ip:${clientIp(request)}`, 3600_000, 30);
  if (!limit.allowed) return fail(429, "rate_limited", "Too many attempts. Try again later.", { "retry-after": String(limit.retryAfterSeconds) });
  const body = await readJson(request, 2048);
  if (body instanceof Response) return body;
  const b = body as Record<string, unknown>;
  if (typeof b?.password !== "string") return fail(400, "bad_request", "A new password is required.");
  // Check the password before spending the token, so a typo does not burn the link.
  if (authMode() === "client" ? b.kdf !== CLIENT_KDF || !isClientKey(b.password) : b.password.length < 10 || b.password.length > 200) return fail(400, authMode() === "client" ? "bad_request" : "weak_password", authMode() === "client" ? "Reload the page and try again." : MESSAGE.weak_password);
  const userId = await consumeToken(pool, String(b.token ?? ""), "reset");
  if (!userId) return fail(400, "invalid_token", "This link is invalid, expired or already used. Request a new one.");
  await resetPassword(pool, userId, b.password);
  await markEmailVerified(pool, userId); // receiving the reset email proves the address
  const row = (await pool.query<{ email: string }>("select email from users where id = $1", [userId])).rows[0];
  if (row) await sendMail(pool, passwordChangedEmail(row.email));
  return json(200, { ok: true }, { "set-cookie": clearedCookie(request) });
}

export const handleSignUp = guard(handleSignUpImpl);
export const handleSignIn = guard(handleSignInImpl);
export const handleSignOut = guard(handleSignOutImpl);
export const handleSignOutAll = guard(handleSignOutAllImpl);
export const handleMe = guard(handleMeImpl);
export const handleDeleteAccount = guard(handleDeleteAccountImpl);
export const handleVerifyRequest = guard(handleVerifyRequestImpl);
export const handleVerifyConfirm = guard(handleVerifyConfirmImpl);
export const handleResetRequest = guard(handleResetRequestImpl);
export const handleResetConfirm = guard(handleResetConfirmImpl);
