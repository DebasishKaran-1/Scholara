import "server-only";

/**
 * Google sign-in (M-OAuth): the standard authorization-code flow. Scholara never sees the user's Google password; Google
 * verifies them and hands back an access token, which is exchanged once for the profile (sub, email, name) and then
 * discarded — nothing from Google is stored beyond the `sub` already saved against the account.
 */

export const googleConfigured = (): boolean => !!process.env.GOOGLE_CLIENT_ID?.trim() && !!process.env.GOOGLE_CLIENT_SECRET?.trim();

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo";

export function buildGoogleAuthUrl(state: string, redirectUri: string): string {
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID ?? "",
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    prompt: "select_account",
  });
  return `${AUTH_URL}?${params.toString()}`;
}

export interface GoogleProfile {
  sub: string;
  email: string;
  name: string;
}
export type GoogleExchangeError = "exchange_failed" | "userinfo_failed" | "email_not_verified";
export type GoogleExchangeResult = { ok: true; profile: GoogleProfile } | { ok: false; error: GoogleExchangeError };

/** Exchanges an authorization code for the signed-in Google profile. Requires Google's own `email_verified` claim. */
export async function exchangeGoogleCode(code: string, redirectUri: string): Promise<GoogleExchangeResult> {
  const clientId = process.env.GOOGLE_CLIENT_ID ?? "";
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET ?? "";
  let tokenRes: Response;
  try {
    tokenRes = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code" }),
    });
  } catch {
    return { ok: false, error: "exchange_failed" };
  }
  if (!tokenRes.ok) return { ok: false, error: "exchange_failed" };
  const tokens = (await tokenRes.json().catch(() => null)) as { access_token?: string } | null;
  if (!tokens?.access_token) return { ok: false, error: "exchange_failed" };

  let infoRes: Response;
  try {
    infoRes = await fetch(USERINFO_URL, { headers: { authorization: `Bearer ${tokens.access_token}` } });
  } catch {
    return { ok: false, error: "userinfo_failed" };
  }
  if (!infoRes.ok) return { ok: false, error: "userinfo_failed" };
  const info = (await infoRes.json().catch(() => null)) as { sub?: string; email?: string; email_verified?: boolean | string; name?: string } | null;
  if (!info?.sub || !info.email) return { ok: false, error: "userinfo_failed" };
  if (info.email_verified !== true && info.email_verified !== "true") return { ok: false, error: "email_not_verified" };
  return { ok: true, profile: { sub: info.sub, email: info.email, name: typeof info.name === "string" ? info.name.slice(0, 100) : "" } };
}
