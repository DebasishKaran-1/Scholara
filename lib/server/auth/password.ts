import "server-only";
import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";

/** Password hashing with scrypt from node:crypto (no custom primitive). Format: scrypt$N$r$p$salt$hash, all parameters stored so they can be raised later. */

const N = 2 ** 15, R = 8, P = 1, KEYLEN = 64;
const scrypt = (pw: string, salt: Buffer, keylen: number, opts: ScryptOptions) => new Promise<Buffer>((res, rej) => scryptCb(pw, salt, keylen, opts, (e, k) => (e ? rej(e) : res(k))));
const opts = (n: number, r: number, p: number): ScryptOptions => ({ N: n, r, p, maxmem: 128 * n * r * 2 });

/**
 * Two ways to keep a password. "server" (default): the browser sends the password and the server stretches it with scrypt.
 * "client" (SCHOLARA_AUTH_MODE=client, for hosts with a tiny CPU budget such as Cloudflare Workers Free): the browser stretches the
 * password with PBKDF2-SHA256 (see lib/store/client-kdf.ts) and sends only the 256-bit result; the server stores a salted HMAC of it.
 * An attacker holding the database must still run the browser's full stretch for every guess, so the cost per guess is the same as
 * a server-side PBKDF2 of that strength, while the server does almost no work. A deployment uses one mode; hashes of the other
 * mode cannot be verified (users reset their password when a deployment changes mode).
 */
export const authMode = (): "server" | "client" => (process.env.SCHOLARA_AUTH_MODE === "client" ? "client" : "server");
export const CLIENT_KDF = "pbkdf2-sha256:1000000";
/** What the browser sends in client mode: a base64url 256-bit key. */
export const isClientKey = (v: string): boolean => /^[A-Za-z0-9_-]{43}$/.test(v);

export const MIN_PASSWORD = 10;
export const MAX_PASSWORD = 200;

export async function hashPassword(password: string): Promise<string> {
  if (authMode() === "client") {
    const salt = randomBytes(16);
    return `ck1$${salt.toString("base64")}$${createHmac("sha256", salt).update(password).digest("base64")}`;
  }
  const salt = randomBytes(16);
  const key = await scrypt(password.normalize("NFKC"), salt, KEYLEN, opts(N, R, P));
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (authMode() === "client") {
    const [alg, salt, hash] = stored.split("$");
    if (alg !== "ck1" || !salt || !hash) return false; // a server-mode hash cannot be checked here: reset the password
    const expected = Buffer.from(hash, "base64");
    const got = createHmac("sha256", Buffer.from(salt, "base64")).update(password).digest();
    return got.length === expected.length && timingSafeEqual(got, expected);
  }
  const [alg, n, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const key = await scrypt(password.normalize("NFKC"), Buffer.from(salt, "base64"), expected.length, opts(Number(n), Number(r), Number(p)));
  return key.length === expected.length && timingSafeEqual(key, expected);
}
