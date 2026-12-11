import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { Pool } from "pg";

/** Single-use, expiring email tokens (verify 24 h, reset 1 h). 256 random bits; only the SHA-256 is stored. */

export type TokenPurpose = "verify" | "reset";
export const TOKEN_TTL_MS: Record<TokenPurpose, number> = { verify: 24 * 3600_000, reset: 3600_000 };
const hash = (t: string) => createHash("sha256").update(t).digest("hex");

/** Issues a token and cancels any earlier unused token of the same purpose for the user. */
export async function issueToken(pool: Pool, userId: string, purpose: TokenPurpose, now = Date.now()): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query("update email_tokens set used_at = $3 where user_id = $1 and purpose = $2 and used_at is null", [userId, purpose, now]);
  await pool.query("insert into email_tokens (token_hash, user_id, purpose, created_at, expires_at) values ($1,$2,$3,$4,$5)", [hash(token), userId, purpose, now, now + TOKEN_TTL_MS[purpose]]);
  return token;
}

/** Uses the token if it is valid: one atomic update, so two concurrent uses cannot both succeed. Returns the user id. */
export async function consumeToken(pool: Pool, token: string, purpose: TokenPurpose, now = Date.now()): Promise<string | null> {
  if (typeof token !== "string" || token.length < 20 || token.length > 100) return null;
  const r = await pool.query<{ user_id: string }>("update email_tokens set used_at = $3 where token_hash = $1 and purpose = $2 and used_at is null and expires_at > $3 returning user_id", [hash(token), purpose, now]);
  return r.rows[0]?.user_id ?? null;
}
