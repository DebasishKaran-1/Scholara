import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleSignUp } from "../../lib/server/routes/auth";
import { handleUsage } from "../../lib/server/routes/usage";
import { closePools } from "../../lib/server/db/scope";
import { createMemoryMailer, setMailer } from "../../lib/server/mail/mailer";
import { hit, peek } from "../../lib/server/rate-limit";
import { createTestDb, dbEnabled, type TestDb } from "./harness";

const HOST = "localhost:3000";
let db: TestDb;
describe.skipIf(!dbEnabled)("usage and free-tier counters", () => {
  beforeAll(async () => {
    db = await createTestDb();
    const u = (role: string) => { const x = new URL(db.ownerUrl); x.username = role; return x.toString(); };
    process.env.SCHOLARA_DATABASE_URL_APP = u("scholara_app");
    process.env.SCHOLARA_DATABASE_URL_AUTH = u("scholara_auth");
    setMailer(createMemoryMailer());
  });
  afterAll(async () => { setMailer(undefined); await closePools(); await db?.drop(); });

  it("reports the account's storage and the server-wide email allowance, and needs a session", async () => {
    const r = await handleSignUp(new Request(`http://${HOST}/api/auth/signup`, { method: "POST", headers: { host: HOST, "content-type": "application/json", "x-forwarded-for": "9.9.9.9" }, body: JSON.stringify({ email: "u@example.com", password: "a long enough password" }) }));
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
    const u = await (await handleUsage(new Request(`http://${HOST}/api/usage`, { headers: { host: HOST, cookie } }))).json();
    expect(u.storage).toMatchObject({ usedBytes: 0 });
    expect(u.storage.quotaBytes).toBeGreaterThan(0);
    expect(u.email).toMatchObject({ configured: true, dailyCap: 90, monthlyCap: 2900 });
    expect((await handleUsage(new Request(`http://${HOST}/api/usage`, { headers: { host: HOST } }))).status).toBe(401);
  });
  it("the monthly counter is not erased by the housekeeping that clears old windows", async () => {
    const pool = (await import("../../lib/server/db/scope")).getAuthPool();
    const MONTH = 30 * 24 * 3600_000;
    const now = Math.floor(Date.now() / MONTH) * MONTH + 20 * 24 * 3600_000; // 20 days into the window: its start is well over 24 h old
    await hit(pool, "mail:month", MONTH, 2900, now);
    const before = await peek(pool, "mail:month", MONTH, now);
    // force the housekeeping to run many times
    const orig = Math.random; Math.random = () => 0;
    try { for (let i = 0; i < 3; i++) await hit(pool, "probe:x", 1000, 5, now + i); } finally { Math.random = orig; }
    expect(await peek(pool, "mail:month", MONTH, now)).toBe(before);
    expect(before).toBeGreaterThan(0);
  });
});
