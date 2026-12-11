import "server-only";
import type { Pool } from "pg";

/**
 * Fixed-window counters in the database, so the limit holds across server instances and restarts. `hit` counts this request and
 * says whether it is within `max` for the window. Old windows are removed opportunistically. Buckets are opaque strings made by the
 * caller (for example "signin:ip:1.2.3.4"); they must never contain a password or document text.
 */
export async function hit(pool: Pool, bucket: string, windowMs: number, max: number, now = Date.now()): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const start = Math.floor(now / windowMs) * windowMs;
  const r = await pool.query<{ count: number }>("insert into rate_limits (bucket, window_start, count) values ($1,$2,1) on conflict (bucket, window_start) do update set count = rate_limits.count + 1 returning count", [bucket, start]);
  if (Math.random() < 0.01) await pool.query("delete from rate_limits where window_start < $1", [now - 24 * 3600 * 1000]);
  const allowed = r.rows[0].count <= max;
  return { allowed, retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((start + windowMs - now) / 1000)) };
}
