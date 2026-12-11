/**
 * Password stretching in the browser, for servers running SCHOLARA_AUTH_MODE=client (see lib/server/auth/password.ts).
 * PBKDF2-HMAC-SHA256, 1,000,000 iterations, 256-bit output, salted with the (lower-cased) address under a fixed prefix. The result
 * is sent in place of the password; the plain password never leaves the browser. Web Crypto only: no new dependency.
 */
export const CLIENT_KDF = "pbkdf2-sha256:1000000";
const ITERATIONS = 1_000_000;

const b64url = (b: ArrayBuffer): string => {
  let s = "";
  for (const x of new Uint8Array(b)) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export async function deriveClientKey(email: string, password: string, iterations = ITERATIONS): Promise<string> {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey("raw", enc.encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", iterations, salt: enc.encode(`scholara/auth/v1/${email.trim().toLowerCase()}`) }, base, 256);
  return b64url(bits);
}
