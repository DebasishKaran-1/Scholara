import "server-only";
import { sessionAccount, SESSION_COOKIE, SESSION_TTL_MS, type Account } from "./auth/accounts";
import { databaseConfigured, getAuthPool } from "./db/scope";

/** Small helpers shared by the data and account route handlers. JSON only, capped bodies, same-origin only, no CORS. */

export const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

export const fail = (status: number, code: string, message: string, extra: Record<string, string> = {}): Response => json(status, { error: { code, message } }, extra);

/** Refuses requests made by other websites (same rule as the AI route) and anything that is not JSON when a body is expected. */
export function checkRequest(request: Request, opts: { body?: boolean; type?: string } = {}): Response | null {
  const h = request.headers;
  if (opts.body && !/^application\/json\b/i.test(h.get("content-type") ?? "")) return fail(415, "bad_request", "Requests must be JSON.");
  if (opts.type && !h.get("content-type")?.toLowerCase().startsWith(opts.type)) return fail(415, "bad_request", `Requests must be ${opts.type}.`);
  const site = h.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return fail(403, "forbidden", "Requests from other websites are not accepted.");
  const origin = h.get("origin");
  if (origin) {
    let host: string;
    try {
      host = new URL(origin).host;
    } catch {
      return fail(403, "forbidden", "Requests from other websites are not accepted.");
    }
    if (host !== h.get("host")) return fail(403, "forbidden", "Requests from other websites are not accepted.");
  }
  return null;
}

/** Reads a JSON body of at most `maxBytes`. Returns a Response on any problem. */
export async function readJson(request: Request, maxBytes: number): Promise<unknown | Response> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > maxBytes) return fail(413, "too_large", "The request is too large.");
  const text = await request.text();
  if (text.length > maxBytes) return fail(413, "too_large", "The request is too large.");
  try {
    return JSON.parse(text);
  } catch {
    return fail(400, "bad_request", "The body is not valid JSON.");
  }
}

export const cookieValue = (request: Request, name: string): string | undefined => {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
};

export const isHttps = (request: Request) => request.headers.get("x-forwarded-proto") === "https" || new URL(request.url).protocol === "https:";

export const sessionCookie = (request: Request, token: string, expiresAt: number): string =>
  `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(Math.min(SESSION_TTL_MS, expiresAt - Date.now()) / 1000)}${isHttps(request) ? "; Secure" : ""}`;
export const clearedCookie = (request: Request): string => `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttps(request) ? "; Secure" : ""}`;

export const clientIp = (request: Request): string => (request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local").slice(0, 64);

/**
 * A `next`/return-to path that is safe to redirect to after sign-in: internal, not protocol-relative, and not the sign-in
 * flow itself (which would loop). Used by both the sign-in gate and the Google OAuth redirect. Anything else falls back to `/`.
 */
export function safeNextPath(raw: string | null | undefined): string {
  if (!raw || raw.length > 2048) return "/";
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return "/";
  if (raw.startsWith("/sign-in") || raw.startsWith("/api/auth")) return "/";
  return raw;
}

/** The signed-in account for this request, or the Response to return (503 when no database is configured, 401 without a valid session). */
export async function requireAccount(request: Request): Promise<{ account: Account; token: string } | Response> {
  if (!databaseConfigured()) return fail(503, "backend_not_configured", "No database is configured for this server.");
  const token = cookieValue(request, SESSION_COOKIE);
  const account = await sessionAccount(getAuthPool(), token);
  if (!account || !token) return fail(401, "unauthorized", "Sign in to continue.");
  return { account, token };
}

/** Wraps a route handler so an unexpected failure (typically the database being unreachable) becomes a clear 503 instead of an empty 500. Local-only use is unaffected. */
export function guard<A extends unknown[]>(fn: (...args: A) => Promise<Response>): (...args: A) => Promise<Response> {
  return async (...args: A) => {
    try {
      return await fn(...args);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("[route]", msg);
      // Neon's free plan suspends the database when a monthly allowance (compute hours, storage, transfer) is used up.
      if (/quota|exceeded .*(limit|allowance)|disk full|no space left/i.test(msg) && !/timeout exceeded when trying to connect/i.test(msg)) {
        return fail(503, "database_quota", "The free database allowance for this period is used up. Your library on this device is not affected; syncing resumes when the allowance renews.");
      }
      return fail(503, "service_unavailable", "The account service is unavailable right now. Your library on this device is not affected.");
    }
  };
}
