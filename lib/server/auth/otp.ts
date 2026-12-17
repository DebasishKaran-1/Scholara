import "server-only";
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import type { Pool } from "pg";

/**
 * Six-digit email sign-in codes (M-OTP). Codes are generated with node:crypto's cryptographically secure randomInt, never
 * Math.random. Only an HMAC-SHA256 of the code (keyed by SCHOLARA_OTP_SECRET, which doubles as the per-code secret the security
 * requirements ask for) is ever stored; the plaintext exists only in memory on the way to the mailer. A code is single-use,
 * expires in 10 minutes, and locks out after 5 wrong guesses, at which point a fresh code must be requested.
 */

export const OTP_TTL_MS = 10 * 60_000;
export const MAX_ATTEMPTS = 5;
const CODE_LEN = 6;

export const otpConfigured = (): boolean => !!process.env.SCHOLARA_OTP_SECRET?.trim();

function secret(): string {
  const s = process.env.SCHOLARA_OTP_SECRET;
  if (!s) throw new Error("SCHOLARA_OTP_SECRET is not set.");
  return s;
}

export const normEmail = (e: string): string => e.trim().toLowerCase();

function generateCode(): string {
  let digits = "";
  for (let i = 0; i < CODE_LEN; i++) digits += randomInt(10).toString();
  return digits;
}

const hashCode = (email: string, code: string): string => createHmac("sha256", secret()).update(`${email}:${code}`).digest("hex");

/** Issues a code and invalidates any earlier unconsumed code for the email, so only the newest ever verifies. Returns the plaintext code: the only place it exists outside the user's inbox (or the dev console). */
export async function issueOtp(pool: Pool, emailRaw: string, now = Date.now()): Promise<string> {
  const email = normEmail(emailRaw);
  const code = generateCode();
  await pool.query("update otp_codes set consumed_at = $2 where email = $1 and consumed_at is null", [email, now]);
  await pool.query("insert into otp_codes (email, code_hash, created_at, expires_at) values ($1,$2,$3,$4)", [email, hashCode(email, code), now, now + OTP_TTL_MS]);
  // Opportunistic cleanup, same tactic as rate_limits: no cron job needed for a free-tier deployment.
  if (Math.random() < 0.02) await pool.query("delete from otp_codes where expires_at < $1", [now - 24 * 3600_000]);
  return code;
}

/** Seconds since the last code was requested for this email, or null if none was. Used for the exact 60-second resend cooldown (the hourly cap is a separate, coarser rate-limit bucket). */
export async function secondsSinceLastSend(pool: Pool, emailRaw: string, now = Date.now()): Promise<number | null> {
  const email = normEmail(emailRaw);
  const row = (await pool.query<{ created_at: string }>("select created_at from otp_codes where email = $1 order by created_at desc limit 1", [email])).rows[0];
  return row ? Math.floor((now - Number(row.created_at)) / 1000) : null;
}

export type VerifyOtpResult = "ok" | "wrong_code" | "expired" | "too_many_attempts" | "none_pending";

/** Verifies against the latest unconsumed code for the email. Attempt counting and the code comparison both happen here, in one place, so every caller gets the same limit. */
export async function verifyOtp(pool: Pool, emailRaw: string, codeRaw: string, now = Date.now()): Promise<VerifyOtpResult> {
  const email = normEmail(emailRaw);
  const code = codeRaw.trim();
  const row = (
    await pool.query<{ id: string; code_hash: string; expires_at: string; attempts: number }>(
      "select id, code_hash, expires_at, attempts from otp_codes where email = $1 and consumed_at is null order by created_at desc limit 1",
      [email],
    )
  ).rows[0];
  if (!row) return "none_pending";
  if (row.attempts >= MAX_ATTEMPTS) return "too_many_attempts";
  if (Number(row.expires_at) <= now) return "expired";
  const expected = Buffer.from(hashCode(email, code), "hex");
  const got = Buffer.from(row.code_hash, "hex");
  const match = expected.length === got.length && timingSafeEqual(expected, got);
  if (!match) {
    const attempts = row.attempts + 1;
    await pool.query("update otp_codes set attempts = $2 where id = $1", [row.id, attempts]);
    return attempts >= MAX_ATTEMPTS ? "too_many_attempts" : "wrong_code";
  }
  await pool.query("update otp_codes set consumed_at = $2 where id = $1", [row.id, now]);
  return "ok";
}
