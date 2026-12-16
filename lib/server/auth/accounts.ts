import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { hashPassword, MAX_PASSWORD, MIN_PASSWORD, verifyPassword } from "./password";

/**
 * Accounts and sessions (roadmap 3.4). These functions use the AUTH pool: a database role that can read and write `users` and
 * `sessions` and nothing else, so even a bug here cannot read a user's research. Session tokens are 256 random bits; only their
 * SHA-256 is stored, so a database leak does not yield usable sessions.
 */

export const SESSION_COOKIE = "scholara_session";
export const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const RENEW_AFTER_MS = 24 * 3600 * 1000;
const MAX_FAILED = 8;
const LOCK_MS = 15 * 60 * 1000;

export interface Account {
  id: string;
  email: string;
  displayName: string;
  emailVerified?: boolean;
}
export type AuthError = "invalid_email" | "weak_password" | "email_taken" | "bad_credentials" | "locked";
export type AuthResult = { ok: true; account: Account; token: string; expiresAt: number } | { ok: false; error: AuthError };

export const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
const normEmail = (e: string) => e.trim().toLowerCase();

async function audit(pool: Pool, userId: string | null, event: string, detail = "") {
  await pool.query("insert into audit_events (user_id, event, at, detail) values ($1,$2,$3,$4)", [userId, event, Date.now(), detail]);
}

async function newSession(pool: Pool, userId: string): Promise<{ token: string; expiresAt: number }> {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  await pool.query("insert into sessions (token_hash, user_id, created_at, expires_at, last_seen_at) values ($1,$2,$3,$4,$3)", [hashToken(token), userId, now, expiresAt]);
  return { token, expiresAt };
}

export async function signUp(pool: Pool, emailRaw: string, password: string, displayName = ""): Promise<AuthResult> {
  const email = normEmail(emailRaw);
  if (!EMAIL.test(email)) return { ok: false, error: "invalid_email" };
  if (password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) return { ok: false, error: "weak_password" };
  const hash = await hashPassword(password);
  const rows = (await pool.query<{ id: string }>("insert into users (email, password_hash, display_name, created_at) values ($1,$2,$3,$4) on conflict do nothing returning id", [email, hash, displayName.slice(0, 100), Date.now()])).rows;
  if (rows.length === 0) return { ok: false, error: "email_taken" };
  await audit(pool, rows[0].id, "signup");
  const s = await newSession(pool, rows[0].id);
  return { ok: true, account: { id: rows[0].id, email, displayName }, ...s };
}

/** Same error for an unknown email and a wrong password, plus a dummy hash check for unknown emails, so neither reveals which accounts exist. */
const DUMMY = `scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$${Buffer.alloc(64).toString("base64")}`;

export async function signIn(pool: Pool, emailRaw: string, password: string): Promise<AuthResult> {
  const email = normEmail(emailRaw);
  const u = (await pool.query<{ id: string; password_hash: string; display_name: string; failed_logins: number; locked_until: string | null }>("select id, password_hash, display_name, failed_logins, locked_until from users where lower(email) = $1", [email])).rows[0];
  if (!u) {
    await verifyPassword(password, DUMMY);
    return { ok: false, error: "bad_credentials" };
  }
  if (u.locked_until && Number(u.locked_until) > Date.now()) return { ok: false, error: "locked" };
  if (!(await verifyPassword(password, u.password_hash))) {
    const failed = u.failed_logins + 1;
    await pool.query("update users set failed_logins = $2, locked_until = $3 where id = $1", [u.id, failed >= MAX_FAILED ? 0 : failed, failed >= MAX_FAILED ? Date.now() + LOCK_MS : null]);
    await audit(pool, u.id, failed >= MAX_FAILED ? "locked" : "login_failed");
    return { ok: false, error: "bad_credentials" };
  }
  await pool.query("update users set failed_logins = 0, locked_until = null where id = $1", [u.id]);
  await audit(pool, u.id, "login");
  const s = await newSession(pool, u.id);
  return { ok: true, account: { id: u.id, email, displayName: u.display_name }, ...s };
}

/** The account behind a session token, or null when it is unknown or expired. Renews a session that is more than a day old. */
export async function sessionAccount(pool: Pool, token: string | undefined): Promise<Account | null> {
  if (!token || token.length > 200) return null;
  const now = Date.now();
  const r = (await pool.query<{ id: string; email: string; display_name: string; email_verified_at: string | null; expires_at: string; last_seen_at: string }>(
    "select u.id, u.email, u.display_name, u.email_verified_at, s.expires_at, s.last_seen_at from sessions s join users u on u.id = s.user_id where s.token_hash = $1",
    [hashToken(token)],
  )).rows[0];
  if (!r || Number(r.expires_at) <= now) return null;
  if (now - Number(r.last_seen_at) > RENEW_AFTER_MS) await pool.query("update sessions set last_seen_at = $2, expires_at = $3 where token_hash = $1", [hashToken(token), now, now + SESSION_TTL_MS]);
  return { id: r.id, email: r.email, displayName: r.display_name, emailVerified: r.email_verified_at !== null };
}

export async function signOut(pool: Pool, token: string | undefined): Promise<void> {
  if (token) await pool.query("delete from sessions where token_hash = $1", [hashToken(token)]);
}

/** Ends every session of the account (logout everywhere). */
export async function signOutEverywhere(pool: Pool, userId: string): Promise<void> {
  await pool.query("delete from sessions where user_id = $1", [userId]);
  await audit(pool, userId, "logout_all");
}

/** Removes the account; the database cascades to every row it owns. Object storage is cleaned by the caller. */
export async function removeAccount(pool: Pool, userId: string): Promise<void> {
  await audit(pool, null, "account_deleted", userId);
  await pool.query("delete from users where id = $1", [userId]);
}

/**
 * Finds the account for this Google subject, links Google to an existing account with the same (Google-verified)
 * email, or creates a new, password-less account — then signs it in. Always succeeds: Google already proved the
 * email belongs to whoever is signing in, and there is no password to get wrong.
 */
export async function signInWithGoogle(pool: Pool, sub: string, emailRaw: string, displayName: string): Promise<{ account: Account; token: string; expiresAt: number }> {
  const email = normEmail(emailRaw);
  const bySub = (await pool.query<{ id: string; email: string; display_name: string }>("select id, email, display_name from users where google_sub = $1", [sub])).rows[0];
  let userId: string;
  let resultEmail: string;
  let resultName: string;
  if (bySub) {
    userId = bySub.id;
    resultEmail = bySub.email;
    resultName = bySub.display_name;
  } else {
    const byEmail = (await pool.query<{ id: string; display_name: string }>("select id, display_name from users where lower(email) = $1", [email])).rows[0];
    if (byEmail) {
      await pool.query("update users set google_sub = $2, email_verified_at = coalesce(email_verified_at, $3) where id = $1", [byEmail.id, sub, Date.now()]);
      userId = byEmail.id;
      resultEmail = email;
      resultName = byEmail.display_name;
      await audit(pool, userId, "google_linked");
    } else {
      const name = displayName.slice(0, 100);
      const rows = (await pool.query<{ id: string }>(
        "insert into users (email, password_hash, display_name, google_sub, email_verified_at, created_at) values ($1, null, $2, $3, $4, $5) returning id",
        [email, name, sub, Date.now(), Date.now()],
      )).rows;
      userId = rows[0].id;
      resultEmail = email;
      resultName = name;
      await audit(pool, userId, "google_signup");
    }
  }
  await pool.query("update users set failed_logins = 0, locked_until = null where id = $1", [userId]);
  await audit(pool, userId, "google_login");
  const s = await newSession(pool, userId);
  return { account: { id: userId, email: resultEmail, displayName: resultName, emailVerified: true }, ...s };
}

/**
 * Finds the account for this (now code-verified) email, or creates a password-less, Google-less account for it — then signs it
 * in. Mirrors signInWithGoogle: matching on the verified email is what keeps Google and email-code sign-in from ever creating two
 * accounts for the same person. Always succeeds: the caller already checked the code.
 */
export async function signInWithEmailCode(pool: Pool, emailRaw: string, displayName = ""): Promise<{ account: Account; token: string; expiresAt: number }> {
  const email = normEmail(emailRaw);
  const byEmail = (await pool.query<{ id: string; display_name: string }>("select id, display_name from users where lower(email) = $1", [email])).rows[0];
  let userId: string;
  let resultName: string;
  if (byEmail) {
    userId = byEmail.id;
    resultName = byEmail.display_name;
    await pool.query("update users set email_verified_at = coalesce(email_verified_at, $2) where id = $1", [userId, Date.now()]);
  } else {
    const name = displayName.slice(0, 100) || email.split("@")[0].slice(0, 100);
    const rows = (await pool.query<{ id: string }>(
      "insert into users (email, password_hash, display_name, email_verified_at, created_at) values ($1, null, $2, $3, $4) returning id",
      [email, name, Date.now(), Date.now()],
    )).rows;
    userId = rows[0].id;
    resultName = name;
    await audit(pool, userId, "otp_signup");
  }
  await pool.query("update users set failed_logins = 0, locked_until = null where id = $1", [userId]);
  await audit(pool, userId, "otp_login");
  const s = await newSession(pool, userId);
  return { account: { id: userId, email, displayName: resultName, emailVerified: true }, ...s };
}

export async function userByEmail(pool: Pool, emailRaw: string): Promise<{ id: string; email: string } | null> {
  const r = (await pool.query<{ id: string; email: string }>("select id, email from users where lower(email) = $1", [normEmail(emailRaw)])).rows[0];
  return r ?? null;
}

export async function markEmailVerified(pool: Pool, userId: string): Promise<void> {
  await pool.query("update users set email_verified_at = coalesce(email_verified_at, $2) where id = $1", [userId, Date.now()]);
  await audit(pool, userId, "email_verified");
}

/** Sets a new password after a reset: clears the lockout and ends every session. */
export async function resetPassword(pool: Pool, userId: string, password: string): Promise<"ok" | "weak_password"> {
  if (password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) return "weak_password";
  await pool.query("update users set password_hash = $2, failed_logins = 0, locked_until = null where id = $1", [userId, await hashPassword(password)]);
  await pool.query("delete from sessions where user_id = $1", [userId]);
  await audit(pool, userId, "password_reset");
  return "ok";
}
