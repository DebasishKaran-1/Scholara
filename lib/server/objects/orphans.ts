import "server-only";
import type { Pool } from "pg";
import { listPdfs } from "../dal/files";
import { withUser } from "../db/scope";
import { pdfKey, type ObjectStore } from "./store";

/**
 * Orphan cleanup. An object is an orphan when no live file record of its owner points at it: an upload whose "complete" step never
 * came, a file removed while its bytes lingered, or an account deleted while storage was unreachable. Objects younger than the grace
 * period are left alone (an upload may be about to be completed). Records whose object is missing are only reported, never changed.
 * Safe to run repeatedly; run it from a schedule.
 */
export interface CleanupReport {
  checked: number;
  deleted: string[];
  /** Live records whose bytes are not in storage. Reported only. */
  missing: { userId: string; fileId: string }[];
}

export async function cleanupOrphans(o: { store: ObjectStore; authPool: Pool; appPool: Pool; now?: number; graceMs?: number; dryRun?: boolean }): Promise<CleanupReport> {
  const now = o.now ?? Date.now();
  const grace = o.graceMs ?? 3600_000;
  const report: CleanupReport = { checked: 0, deleted: [], missing: [] };
  const users = (await o.authPool.query<{ id: string }>("select id from users")).rows.map((r) => r.id);
  const known = new Set(users);
  const owned = new Set<string>();
  for (const id of users) {
    const recs = await withUser(o.appPool, id, (db) => listPdfs(db));
    for (const r of recs) if (r.hasObject && r.deletedAt === undefined) owned.add(pdfKey(id, r.id));
  }
  const present = new Set<string>();
  for (const obj of await o.store.list("u/")) {
    report.checked++;
    present.add(obj.key);
    const owner = /^u\/([0-9a-f-]{36})\//.exec(obj.key)?.[1];
    const orphan = !owned.has(obj.key) || !owner || !known.has(owner);
    if (orphan && now - obj.modifiedAt >= grace) {
      if (!o.dryRun) await o.store.delete(obj.key);
      report.deleted.push(obj.key);
    }
  }
  for (const id of users) {
    const recs = await withUser(o.appPool, id, (db) => listPdfs(db));
    for (const r of recs) if (r.hasObject && r.deletedAt === undefined && !present.has(pdfKey(id, r.id))) report.missing.push({ userId: id, fileId: r.id });
  }
  return report;
}
