import "server-only";
import { Pool, type PoolClient, type QueryResultRow } from "pg";

/**
 * The only way to reach library data (roadmap 3.10, layer 1). `withUser` opens a transaction, sets the verified user id for the
 * database's row-level security policies, and hands the DAL a `UserDb`. DAL functions take a `UserDb` and nothing else that
 * identifies a user, so no function can be called for a user the caller has not authenticated, and no request value ever names one.
 */

declare const brand: unique symbol;

export interface UserDb {
  readonly [brand]: true;
  /** The verified user id (for audit rows and keys, never for filtering: row-level security does the filtering). */
  readonly userId: string;
  query<R extends QueryResultRow = QueryResultRow>(text: string, params?: readonly unknown[]): Promise<R[]>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function withUser<T>(pool: Pool, userId: string, fn: (db: UserDb) => Promise<T>): Promise<T> {
  if (!UUID.test(userId)) throw new Error("withUser needs a verified user id.");
  const client: PoolClient = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.user_id', $1, true)", [userId]);
    const db = { userId, query: async (text: string, params?: readonly unknown[]) => (await client.query(text, params as unknown[] | undefined)).rows } as unknown as UserDb;
    const out = await fn(db);
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

let appPool: Pool | undefined;
let authPool: Pool | undefined;

/** Connection strings: SCHOLARA_DATABASE_URL_APP (role scholara_app) and SCHOLARA_DATABASE_URL_AUTH (role scholara_auth). */
export function getAppPool(): Pool {
  const url = process.env.SCHOLARA_DATABASE_URL_APP;
  if (!url) throw new Error("SCHOLARA_DATABASE_URL_APP is not set.");
  return (appPool ??= new Pool({ connectionString: url, max: 10 }));
}
export function getAuthPool(): Pool {
  const url = process.env.SCHOLARA_DATABASE_URL_AUTH;
  if (!url) throw new Error("SCHOLARA_DATABASE_URL_AUTH is not set.");
  return (authPool ??= new Pool({ connectionString: url, max: 5 }));
}
export const databaseConfigured = (): boolean => !!process.env.SCHOLARA_DATABASE_URL_APP && !!process.env.SCHOLARA_DATABASE_URL_AUTH;

/** Ends both pools (tests and graceful shutdown). */
export async function closePools(): Promise<void> {
  const pools = [appPool, authPool];
  appPool = undefined;
  authPool = undefined;
  await Promise.all(pools.map((p) => p?.end()));
}
