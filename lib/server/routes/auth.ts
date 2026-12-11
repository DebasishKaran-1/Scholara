import "server-only";
import { removeAccount, signIn, signOut, signOutEverywhere, signUp, SESSION_COOKIE, type AuthError } from "../auth/accounts";
import { databaseConfigured, getAuthPool } from "../db/scope";
import { checkRequest, clearedCookie, clientIp, cookieValue, fail, json, readJson, requireAccount, sessionCookie } from "../http";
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
  return { email: b.email, password: b.password, displayName: typeof b.displayName === "string" ? b.displayName : "" };
}

export async function handleSignUp(request: Request): Promise<Response> {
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
  return json(201, { account: r.account }, { "set-cookie": sessionCookie(request, r.token, r.expiresAt) });
}

export async function handleSignIn(request: Request): Promise<Response> {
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

export async function handleSignOut(request: Request): Promise<Response> {
  const denied = checkRequest(request);
  if (denied) return denied;
  if (databaseConfigured()) await signOut(getAuthPool(), cookieValue(request, SESSION_COOKIE));
  return json(200, { ok: true }, { "set-cookie": clearedCookie(request) });
}

export async function handleSignOutAll(request: Request): Promise<Response> {
  const denied = checkRequest(request);
  if (denied) return denied;
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  await signOutEverywhere(getAuthPool(), s.account.id);
  return json(200, { ok: true }, { "set-cookie": clearedCookie(request) });
}

/** Who is signed in. 200 with `account: null` when nobody is, so the page can tell "local only" from "backend missing". */
export async function handleMe(request: Request): Promise<Response> {
  const denied = checkRequest(request);
  if (denied) return denied;
  if (!databaseConfigured()) return json(200, { backend: false, account: null });
  const s = await requireAccount(request);
  if (s instanceof Response) return s.status === 401 ? json(200, { backend: true, account: null }) : s;
  return json(200, { backend: true, account: s.account });
}

/** Permanently deletes the account and every row it owns. Requires the password again. */
export async function handleDeleteAccount(request: Request): Promise<Response> {
  const denied = checkRequest(request, { body: true });
  if (denied) return denied;
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  const body = await readJson(request, 4096);
  if (body instanceof Response) return body;
  const password = (body as Record<string, unknown>)?.password;
  if (typeof password !== "string") return fail(400, "bad_request", "Enter your password to delete the account.");
  const pool = getAuthPool();
  const again = await signIn(pool, s.account.email, password);
  if (!again.ok) return fail(again.error === "locked" ? 429 : 401, again.error, MESSAGE[again.error]);
  await removeAccount(pool, s.account.id);
  await getObjectStore().deletePrefix(userPrefix(s.account.id)); // the files go with the account
  return json(200, { ok: true }, { "set-cookie": clearedCookie(request) });
}
