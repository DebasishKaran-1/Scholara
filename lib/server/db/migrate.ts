import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";

/**
 * Plain-SQL migration runner (roadmap 3.7). Files are `NNNN_name.sql` with an optional `NNNN_name.down.sql`. Applied versions are
 * recorded with a checksum in schema_migrations, so an edited migration is detected instead of silently diverging. Each migration
 * runs in one transaction. Run with the OWNER connection, never the application role.
 */

export interface MigrationFile {
  version: string;
  name: string;
  up: string;
  down?: string;
  checksum: string;
}

export function readMigrations(dir: string): MigrationFile[] {
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql"));
  return files
    .filter((f) => !f.endsWith(".down.sql"))
    .sort()
    .map((f) => {
      const m = /^(\d{4})_(.+)\.sql$/.exec(f);
      if (!m) throw new Error(`Migration file name must be NNNN_name.sql: ${f}`);
      const up = readFileSync(join(dir, f), "utf8");
      const downName = f.replace(/\.sql$/, ".down.sql");
      return { version: m[1], name: m[2], up, down: files.includes(downName) ? readFileSync(join(dir, downName), "utf8") : undefined, checksum: createHash("sha256").update(up).digest("hex") };
    });
}

const ensure = (c: Client) => c.query("create table if not exists schema_migrations (version text primary key, name text not null, checksum text not null, applied_at timestamptz not null default now())");

export async function migrate(url: string, dir: string): Promise<{ applied: string[] }> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await ensure(client);
    const done = new Map((await client.query<{ version: string; checksum: string }>("select version, checksum from schema_migrations")).rows.map((r) => [r.version, r.checksum]));
    const applied: string[] = [];
    for (const m of readMigrations(dir)) {
      const known = done.get(m.version);
      if (known !== undefined) {
        if (known !== m.checksum) throw new Error(`Migration ${m.version}_${m.name} was changed after it was applied. Add a new migration instead.`);
        continue;
      }
      await client.query("begin");
      try {
        await client.query(m.up);
        await client.query("insert into schema_migrations (version, name, checksum) values ($1, $2, $3)", [m.version, m.name, m.checksum]);
        await client.query("commit");
      } catch (e) {
        await client.query("rollback");
        throw new Error(`Migration ${m.version}_${m.name} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      applied.push(m.version);
    }
    return { applied };
  } finally {
    await client.end();
  }
}

/** Reverts the most recently applied migration with its .down.sql. Throws when there is none. */
export async function rollback(url: string, dir: string): Promise<string> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await ensure(client);
    const last = (await client.query<{ version: string }>("select version from schema_migrations order by version desc limit 1")).rows[0];
    if (!last) throw new Error("Nothing to roll back.");
    const m = readMigrations(dir).find((x) => x.version === last.version);
    if (!m?.down) throw new Error(`Migration ${last.version} has no .down.sql.`);
    await client.query("begin");
    try {
      await client.query(m.down);
      await client.query("delete from schema_migrations where version = $1", [m.version]);
      await client.query("commit");
    } catch (e) {
      await client.query("rollback");
      throw e;
    }
    return m.version;
  } finally {
    await client.end();
  }
}
