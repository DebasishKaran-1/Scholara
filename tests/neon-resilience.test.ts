import { describe, expect, it, vi } from "vitest";
import type { Pool, PoolClient } from "pg";
import { connectWithRetry } from "../lib/server/db/scope";
import { guard } from "../lib/server/http";

const client = {} as PoolClient;
const poolFailing = (errors: string[]) => {
  let i = 0;
  return { connect: vi.fn(async () => { if (i < errors.length) throw new Error(errors[i++]); return client; }) } as unknown as Pool & { connect: ReturnType<typeof vi.fn> };
};

describe("waking database (Neon scale-to-zero)", () => {
  it("retries a transient connect failure and then succeeds", async () => {
    const p = poolFailing(["Connection terminated unexpectedly", "connect ETIMEDOUT 1.2.3.4:5432"]);
    expect(await connectWithRetry(p, 4, 1)).toBe(client);
    expect(p.connect).toHaveBeenCalledTimes(3);
  });
  it("gives up after the attempts and rethrows", async () => {
    const p = poolFailing(Array(10).fill("connect ECONNREFUSED 127.0.0.1:5432"));
    await expect(connectWithRetry(p, 3, 1)).rejects.toThrow(/ECONNREFUSED/);
    expect(p.connect).toHaveBeenCalledTimes(3);
  });
  it("does not retry errors that are not about reachability (wrong password, missing database)", async () => {
    const p = poolFailing(['password authentication failed for user "x"']);
    await expect(connectWithRetry(p, 4, 1)).rejects.toThrow(/password authentication/);
    expect(p.connect).toHaveBeenCalledTimes(1);
  });
});

describe("route guard", () => {
  const run = async (msg: string) => { const r = await guard(async () => { throw new Error(msg); })(); return { status: r.status, body: await r.json() }; };
  it("turns an unreachable database into a clear 503", async () => {
    const r = await run("connect ECONNREFUSED");
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe("service_unavailable");
    expect(JSON.stringify(r.body)).not.toContain("ECONNREFUSED");
  });
  it("names an exhausted free allowance as such", async () => {
    const r = await run("Your project has exceeded the data transfer quota. Upgrade your plan to increase limits.");
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe("database_quota");
    expect(r.body.error.message).toMatch(/allowance/);
  });
  it("passes normal responses through untouched", async () => {
    const r = await guard(async () => new Response("ok", { status: 201 }))();
    expect(r.status).toBe(201);
  });
});
