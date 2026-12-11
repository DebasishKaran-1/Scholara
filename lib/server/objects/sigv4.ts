import { createHash, createHmac } from "node:crypto";

/**
 * AWS Signature Version 4, the part S3-compatible stores (Cloudflare R2) need: signing a request with headers, and building a
 * presigned URL. Written against the public specification and checked against AWS's published test vector in tests/objects-sigv4.
 * Pure: no network, no clock unless passed in. Keys and secrets never leave this process.
 */

export interface Creds {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service: string;
}

const sha256hex = (d: string | Uint8Array) => createHash("sha256").update(d).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();
export const hashHex = sha256hex;

/** RFC 3986 encoding as AWS wants it: everything except A-Za-z0-9-_.~ is percent-encoded. `/` is kept in paths. */
export const encodeRfc3986 = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
export const encodePath = (p: string): string => p.split("/").map(encodeRfc3986).join("/");

const amzDate = (d: Date) => d.toISOString().replace(/[:-]|\.\d{3}/g, "");

function signingKey(c: Creds, date: string): Buffer {
  return hmac(hmac(hmac(hmac(`AWS4${c.secretAccessKey}`, date), c.region), c.service), "aws4_request");
}

function canonicalQuery(params: [string, string][]): string {
  return params.map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("&");
}

export interface SignInput {
  method: string;
  host: string;
  /** Already-encoded absolute path, e.g. "/bucket/u/abc/pdf/x". */
  path: string;
  query?: [string, string][];
  headers?: Record<string, string>;
  /** Hex SHA-256 of the body, or "UNSIGNED-PAYLOAD". */
  payloadHash: string;
  now: Date;
}

/** Headers to send (including Authorization) for a request signed with the Authorization header. */
export function signRequest(c: Creds, i: SignInput): Record<string, string> {
  const dt = amzDate(i.now);
  const date = dt.slice(0, 8);
  const headers: Record<string, string> = { ...Object.fromEntries(Object.entries(i.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()])), host: i.host, "x-amz-date": dt, "x-amz-content-sha256": i.payloadHash };
  const names = Object.keys(headers).sort();
  const canonical = [i.method.toUpperCase(), i.path, canonicalQuery(i.query ?? []), names.map((n) => `${n}:${headers[n]}\n`).join(""), names.join(";"), i.payloadHash].join("\n");
  const scope = `${date}/${c.region}/${c.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", dt, scope, sha256hex(canonical)].join("\n");
  const signature = createHmac("sha256", signingKey(c, date)).update(toSign).digest("hex");
  const out: Record<string, string> = { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` };
  delete out.host; // the HTTP client sets Host itself
  return out;
}

export interface PresignInput {
  method: string;
  host: string;
  path: string;
  /** Extra headers the caller must send exactly as given (they are part of the signature). */
  headers?: Record<string, string>;
  expiresSeconds: number;
  now: Date;
}

/** A URL that carries its own authorisation for one method and one object until it expires. */
export function presignUrl(c: Creds, i: PresignInput, scheme = "https"): string {
  const dt = amzDate(i.now);
  const date = dt.slice(0, 8);
  const scope = `${date}/${c.region}/${c.service}/aws4_request`;
  const headers: Record<string, string> = { ...Object.fromEntries(Object.entries(i.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()])), host: i.host };
  const names = Object.keys(headers).sort();
  const query: [string, string][] = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${c.accessKeyId}/${scope}`],
    ["X-Amz-Date", dt],
    ["X-Amz-Expires", String(Math.min(604800, Math.max(1, Math.floor(i.expiresSeconds))))],
    ["X-Amz-SignedHeaders", names.join(";")],
  ];
  const canonical = [i.method.toUpperCase(), i.path, canonicalQuery(query), names.map((n) => `${n}:${headers[n]}\n`).join(""), names.join(";"), "UNSIGNED-PAYLOAD"].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", dt, scope, sha256hex(canonical)].join("\n");
  const signature = createHmac("sha256", signingKey(c, date)).update(toSign).digest("hex");
  return `${scheme}://${i.host}${i.path}?${canonicalQuery(query)}&X-Amz-Signature=${signature}`;
}

/** For tests and the fake server: recompute the Authorization signature of a received request. */
export function authorizationFor(c: Creds, i: SignInput): string {
  return signRequest(c, i).authorization;
}
