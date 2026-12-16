import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signUp } from "../../lib/server/auth/accounts";
import { closePools } from "../../lib/server/db/scope";
import { proxy } from "../../proxy";
import { createTestDb, dbEnabled, type TestDb } from "./harness";

/**
 * The sign-in gate (M-gate), walking the real route list so a new API route is protected by default even if whoever adds it
 * forgets to call requireAccount() itself. Finds every app/api/**\/route.ts file instead of a hand-kept list, so it can't
 * go stale: a new route starts out gated unless someone deliberately widens the allowlist in proxy.ts.
 */

const HOST = "localhost:3000";

/** Every API route's URL path, straight from the filesystem. A `[param]` segment becomes a harmless literal. */
function apiRoutePaths(): string[] {
  const root = join(__dirname, "../../app/api");
  const paths: string[] = [];
  const walk = (dir: string, urlPrefix: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        const seg = name.startsWith("[") && name.endsWith("]") ? "x" : name;
        walk(full, `${urlPrefix}/${seg}`);
      } else if (name === "route.ts") {
        paths.push(urlPrefix);
      }
    }
  };
  walk(root, "/api");
  return paths;
}

// /api/auth/signout-all is deliberately NOT here: unlike plain sign-out, it requires an account (it signs out every session
// of that account), and already 401s when signed out per its own requireAccount() check (see tests/db/routes.test.ts).
const ALLOWED = ["/api/auth/google", "/api/auth/google/callback", "/api/auth/otp/send", "/api/auth/otp/verify", "/api/auth/signout", "/api/auth/me"];

describe.skipIf(!dbEnabled)("sign-in gate: route walk", () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await createTestDb();
    const u = (role: string) => { const x = new URL(db.ownerUrl); x.username = role; return x.toString(); };
    process.env.SCHOLARA_DATABASE_URL_APP = u("scholara_app");
    process.env.SCHOLARA_DATABASE_URL_AUTH = u("scholara_auth");
  });
  afterAll(async () => {
    await closePools();
    await db?.drop();
  });

  const req = (path: string, cookie?: string) => new NextRequest(`http://${HOST}${path}`, { headers: { host: HOST, ...(cookie ? { cookie } : {}) } });

  it("finds API routes to walk (the list itself is not stale)", () => {
    const paths = apiRoutePaths();
    expect(paths.length).toBeGreaterThan(20);
    expect(paths).toContain("/api/sync/pull");
    expect(paths).toContain("/api/auth/otp/send");
  });

  it("protects every API route not explicitly allowlisted, signed out", async () => {
    for (const path of apiRoutePaths()) {
      const res = await proxy(req(path));
      if (ALLOWED.includes(path)) expect([200, undefined]).toContain(res?.status ?? 200);
      else expect(res?.status).toBe(401);
    }
  });

  it("401s are JSON, never the page HTML, and never cached", async () => {
    const res = await proxy(req("/api/sync/pull"));
    expect(res?.status).toBe(401);
    expect(res?.headers.get("content-type")).toContain("application/json");
    expect(res?.headers.get("cache-control")).toContain("no-store");
    const body = await res!.json();
    expect(body.error.code).toBe("unauthorized");
  });

  it("redirects a signed-out page request to /sign-in, remembering where it was going", async () => {
    const res = await proxy(req("/?doc=42"));
    expect(res?.status).toBe(307); // NextResponse.redirect's default
    const loc = new URL(res!.headers.get("location")!);
    expect(loc.pathname).toBe("/sign-in");
    expect(loc.searchParams.get("next")).toBe("/?doc=42");
  });

  it("never redirects back into the sign-in flow itself (no loop)", async () => {
    const res = await proxy(req("/sign-in?next=%2Fsign-in"));
    expect(res?.status ?? 200).not.toBe(307); // signed out: /sign-in itself passes through, unredirected
  });

  it("lets a signed-in visitor through, and bounces them off /sign-in back into the app", async () => {
    const up = await signUp(db.authPool, "gatewalk@example.com", "a long enough password", "Gate Walker");
    if (!up.ok) throw new Error("signup");
    const cookie = `scholara_session=${up.token}`;

    for (const path of apiRoutePaths()) {
      const res = await proxy(req(path, cookie));
      expect(res?.status ?? 200).not.toBe(401);
    }
    const page = await proxy(req("/", cookie));
    expect(page?.status ?? 200).not.toBe(307);

    const signInVisit = await proxy(req("/sign-in", cookie));
    expect(signInVisit?.status).toBe(307);
    expect(new URL(signInVisit!.headers.get("location")!).pathname).toBe("/");
  });

  it("bypasses the gate entirely when no database is configured (the pre-M6 local-only app)", async () => {
    const appUrl = process.env.SCHOLARA_DATABASE_URL_APP;
    const authUrl = process.env.SCHOLARA_DATABASE_URL_AUTH;
    delete process.env.SCHOLARA_DATABASE_URL_APP;
    delete process.env.SCHOLARA_DATABASE_URL_AUTH;
    try {
      const res = await proxy(req("/api/sync/pull"));
      expect(res?.status ?? 200).not.toBe(401);
      const page = await proxy(req("/"));
      expect(page?.status ?? 200).not.toBe(307);
    } finally {
      process.env.SCHOLARA_DATABASE_URL_APP = appUrl;
      process.env.SCHOLARA_DATABASE_URL_AUTH = authUrl;
    }
  });
});
