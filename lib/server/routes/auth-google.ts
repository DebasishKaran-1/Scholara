import "server-only";
import { randomBytes } from "node:crypto";
import { signInWithGoogle } from "../auth/accounts";
import { buildGoogleAuthUrl, exchangeGoogleCode, googleConfigured } from "../auth/google-oauth";
import { databaseConfigured, getAuthPool } from "../db/scope";
import { clientIp, guard, isHttps, safeNextPath, sessionCookie } from "../http";
import { appUrl } from "../mail/mailer";
import { hit } from "../rate-limit";

/** Google sign-in (M-OAuth). The Next.js route files are one-line wrappers so these can be tested without a server. */

const STATE_COOKIE = "scholara_oauth_state";
const NEXT_COOKIE = "scholara_oauth_next";
const STATE_PATH = "/api/auth/google";
const STATE_TTL_S = 600;

const stateCookie = (request: Request, value: string): string => `${STATE_COOKIE}=${value}; Path=${STATE_PATH}; HttpOnly; SameSite=Lax; Max-Age=${STATE_TTL_S}${isHttps(request) ? "; Secure" : ""}`;
const clearedStateCookie = (request: Request): string => `${STATE_COOKIE}=; Path=${STATE_PATH}; HttpOnly; SameSite=Lax; Max-Age=0${isHttps(request) ? "; Secure" : ""}`;
// The intended post-sign-in page (the gate's `next`), carried the same way as the CSRF state across the Google redirect round trip.
const nextCookie = (request: Request, value: string): string => `${NEXT_COOKIE}=${encodeURIComponent(value)}; Path=${STATE_PATH}; HttpOnly; SameSite=Lax; Max-Age=${STATE_TTL_S}${isHttps(request) ? "; Secure" : ""}`;
const clearedNextCookie = (request: Request): string => `${NEXT_COOKIE}=; Path=${STATE_PATH}; HttpOnly; SameSite=Lax; Max-Age=0${isHttps(request) ? "; Secure" : ""}`;

function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

/** A redirect carrying one or more Set-Cookie headers (a plain header object can hold only one). */
function redirectWithCookies(location: string, cookies: string[]): Response {
  const headers = new Headers({ location });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 302, headers });
}
const redirectError = (reason: string): Response => new Response(null, { status: 302, headers: { location: `${appUrl()}/#google=error&reason=${reason}` } });

async function handleGoogleStartImpl(request: Request): Promise<Response> {
  if (request.method !== "GET") return new Response(null, { status: 405 });
  if (!googleConfigured() || !databaseConfigured()) return redirectError("not_configured");
  const state = randomBytes(24).toString("base64url");
  const next = safeNextPath(new URL(request.url).searchParams.get("next"));
  const redirectUri = `${appUrl()}/api/auth/google/callback`;
  return redirectWithCookies(buildGoogleAuthUrl(state, redirectUri), [stateCookie(request, state), nextCookie(request, next)]);
}

async function handleGoogleCallbackImpl(request: Request): Promise<Response> {
  if (!googleConfigured() || !databaseConfigured()) return redirectError("not_configured");
  const url = new URL(request.url);
  const clearState = clearedStateCookie(request);
  const clearNext = clearedNextCookie(request);
  const next = safeNextPath(readCookie(request, NEXT_COOKIE) ? decodeURIComponent(readCookie(request, NEXT_COOKIE)!) : null);
  if (url.searchParams.get("error")) return redirectWithCookies(`${appUrl()}/#google=error&reason=denied`, [clearState, clearNext]);

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookieState = readCookie(request, STATE_COOKIE);
  if (!code || !state || !cookieState || state !== cookieState) return redirectWithCookies(`${appUrl()}/#google=error&reason=state_mismatch`, [clearState, clearNext]);

  const pool = getAuthPool();
  const limit = await hit(pool, `google:ip:${clientIp(request)}`, 600_000, 30);
  if (!limit.allowed) return redirectWithCookies(`${appUrl()}/#google=error&reason=rate_limited`, [clearState, clearNext]);

  const redirectUri = `${appUrl()}/api/auth/google/callback`;
  const exchanged = await exchangeGoogleCode(code, redirectUri);
  if (!exchanged.ok) return redirectWithCookies(`${appUrl()}/#google=error&reason=${exchanged.error}`, [clearState, clearNext]);

  const s = await signInWithGoogle(pool, exchanged.profile.sub, exchanged.profile.email, exchanged.profile.name);
  return redirectWithCookies(`${appUrl()}${next}#google=ok`, [clearState, clearNext, sessionCookie(request, s.token, s.expiresAt)]);
}

export const handleGoogleStart = guard(handleGoogleStartImpl);
export const handleGoogleCallback = guard(handleGoogleCallbackImpl);
