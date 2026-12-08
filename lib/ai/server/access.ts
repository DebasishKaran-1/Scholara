import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import type { AiErrorCode } from "../types";
import type { AiServerConfig } from "./config";

/**
 * Request checks for the AI route (approved decision A3-L).
 *
 * These protect against requests made by OTHER WEBSITES open in the user's browser. They are not authentication: a
 * program outside the browser can send any header it likes. Local development is protected by binding the server to
 * 127.0.0.1 (npm scripts). No AI endpoint may be exposed publicly until server-side authentication and reliable rate
 * limiting exist (A3-P).
 */

export interface AccessDenied {
  status: number;
  code: AiErrorCode;
  message: string;
}

export const TOKEN_HEADER = "x-scholara-ai-token";

const digest = (s: string) => createHash("sha256").update(s).digest();
const sameSecret = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

/**
 * `requireJson` (default true) is for the chat route's POST. The read-only status GET (M4-B) has no body, so it skips
 * only that check; the same-origin and token checks apply unchanged.
 */
export function checkAccess(headers: Headers, config: Pick<AiServerConfig, "accessToken" | "allowedOrigins">, opts: { requireJson?: boolean } = {}): AccessDenied | null {
  const deny = (message: string): AccessDenied => ({ status: 403, code: "forbidden", message });

  // A JSON content type means a cross-site page would need a CORS preflight, which this route never answers.
  const type = headers.get("content-type") ?? "";
  if (opts.requireJson !== false && !/^application\/json\b/i.test(type)) return { status: 415, code: "bad_request", message: "Requests must be JSON." };

  const site = headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return deny("Requests from other websites are not accepted.");

  const origin = headers.get("origin");
  if (origin) {
    let host: string;
    try {
      host = new URL(origin).host;
    } catch {
      return deny("Requests from other websites are not accepted.");
    }
    const own = headers.get("host");
    if (host !== own && !config.allowedOrigins.includes(origin)) return deny("Requests from other websites are not accepted.");
  }

  if (config.accessToken) {
    const given = headers.get(TOKEN_HEADER) ?? "";
    if (!given || !sameSecret(given, config.accessToken)) return deny("The local AI access token is missing or wrong.");
  }
  return null;
}
