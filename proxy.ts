import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { sessionAccount, SESSION_COOKIE } from "./lib/server/auth/accounts";
import { databaseConfigured, getAuthPool } from "./lib/server/db/scope";
import { safeNextPath } from "./lib/server/http";

/**
 * The required sign-in gate (M-gate). Runs on the Node.js runtime (Proxy's default since Next 16), so it can check the
 * session against the real database on every request instead of only trusting the cookie's shape. Everything not on the
 * allowlist below needs a valid session; a page request without one is redirected to /sign-in, an API request gets 401 JSON.
 *
 * If no database is configured at all, there is no account system to gate behind, so the app stays reachable exactly as it
 * always has been (the pre-M6, local-only experience) rather than becoming permanently locked out.
 */

// /sign-in is allowlisted too, but needs its own branch below (redirect away if already signed in), not a blanket pass-through.
const ALLOWED_API_PREFIXES = ["/api/auth/google", "/api/auth/otp/send", "/api/auth/otp/verify", "/api/auth/signout", "/api/auth/me"];
const isAllowedApi = (pathname: string) => ALLOWED_API_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isApi = pathname.startsWith("/api/");
  if (isApi && isAllowedApi(pathname)) return NextResponse.next();
  if (!databaseConfigured()) return NextResponse.next(); // no account system: behave as Scholara always did, local-only

  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const account = token ? await sessionAccount(getAuthPool(), token) : null;

  if (pathname === "/sign-in") {
    if (!account) return NextResponse.next();
    const next = safeNextPath(request.nextUrl.searchParams.get("next"));
    return NextResponse.redirect(new URL(next, request.url));
  }
  if (account) {
    if (isApi) return NextResponse.next();
    // A page, signed in: block the browser's back-forward cache from replaying this after sign-out as a stale, pre-check copy.
    const res = NextResponse.next();
    res.headers.set("cache-control", "no-store");
    return res;
  }

  if (isApi) return Response.json({ error: { code: "unauthorized", message: "Sign in to continue." } }, { status: 401, headers: { "cache-control": "no-store" } });
  const url = new URL("/sign-in", request.url);
  url.searchParams.set("next", pathname + request.nextUrl.search);
  const res = NextResponse.redirect(url);
  res.headers.set("cache-control", "no-store"); // a cached redirect here would keep showing the sign-in page after signing in and going back
  return res;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png|icon-512.png|robots.txt|sitemap.xml).*)"],
};
