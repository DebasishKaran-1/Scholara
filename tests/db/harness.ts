import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { Client, Pool } from "pg";
import { migrate } from "../../lib/server/db/migrate";

/**
 * Integration-test harness: a fresh database per test file on the admin connection in SCHOLARA_TEST_PG, migrated with the real
 * migration files, with pools for the two restricted roles. When SCHOLARA_TEST_PG is not set the suites are skipped, so the
 * offline test run keeps passing.   Start one with: scripts/dev-postgres.sh start
 */

export const ADMIN_URL = process.env.SCHOLARA_TEST_PG;
export const dbEnabled = !!ADMIN_URL;
export const MIGRATIONS = join(__dirname, "../../db/migrations");

const withDb = (url: string, db: string, user?: string) => {
  const u = new URL(url);
  u.pathname = `/${db}`;
  if (user) u.username = user;
  return u.toString();
};

export interface TestDb {
  name: string;
  ownerUrl: string;
  appPool: Pool;
  authPool: Pool;
  ownerPool: Pool;
  drop(): Promise<void>;
}

export async function createTestDb(): Promise<TestDb> {
  const name = `scholara_t_${randomBytes(5).toString("hex")}`;
  const admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();
  const ownerUrl = withDb(ADMIN_URL!, name);
  await migrate(ownerUrl, MIGRATIONS);
  const appPool = new Pool({ connectionString: withDb(ADMIN_URL!, name, "scholara_app"), max: 5 });
  const authPool = new Pool({ connectionString: withDb(ADMIN_URL!, name, "scholara_auth"), max: 3 });
  const ownerPool = new Pool({ connectionString: ownerUrl, max: 2 });
  return {
    name,
    ownerUrl,
    appPool,
    authPool,
    ownerPool,
    async drop() {
      await Promise.all([appPool.end(), authPool.end(), ownerPool.end()]);
      const a = new Client({ connectionString: ADMIN_URL });
      await a.connect();
      await a.query(`drop database if exists ${name} with (force)`);
      await a.end();
    },
  };
}
