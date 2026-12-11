import "server-only";
import type { ObjectInfo, ObjectStore } from "./store";
import { encodePath, hashHex, presignUrl, signRequest, type Creds } from "./sigv4";

/**
 * Cloudflare R2 through its S3-compatible API (path-style, region "auto"). The bucket is private: every request is signed with
 * credentials that exist only in this server process, and the browser only ever receives short-lived presigned URLs for one object
 * and one method. No SDK: the four operations needed are small.
 */

export interface R2Config {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Tests only: a local fake S3 endpoint, e.g. http://127.0.0.1:9000. */
  endpoint?: string;
  fetchFn?: typeof fetch;
  now?: () => Date;
}

export class R2Error extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "R2Error";
  }
}

export function createR2ObjectStore(cfg: R2Config): ObjectStore {
  const creds: Creds = { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, region: "auto", service: "s3" };
  const base = cfg.endpoint ? new URL(cfg.endpoint) : new URL(`https://${cfg.accountId}.r2.cloudflarestorage.com`);
  const host = base.host;
  const scheme = base.protocol.replace(":", "");
  const f = cfg.fetchFn ?? fetch;
  const now = () => (cfg.now ? cfg.now() : new Date());
  const objectPath = (key: string) => `/${cfg.bucket}/${encodePath(key)}`;

  async function call(method: string, path: string, opts: { query?: [string, string][]; body?: Uint8Array; headers?: Record<string, string> } = {}): Promise<Response> {
    const payloadHash = hashHex(opts.body ?? "");
    const headers = signRequest(creds, { method, host, path, query: opts.query, headers: opts.headers, payloadHash, now: now() });
    const qs = opts.query?.length ? `?${opts.query.map(([k, v]) => `${encodeURIComponent(k).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}=${encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`).join("&")}` : "";
    return f(`${scheme}://${host}${path}${qs}`, { method, headers, body: opts.body as BodyInit | undefined, signal: AbortSignal.timeout(60_000) });
  }
  const fail = async (what: string, r: Response) => { throw new R2Error(`R2 ${what} failed (${r.status})`, r.status); };

  async function list(prefix: string): Promise<ObjectInfo[]> {
    const out: ObjectInfo[] = [];
    let token: string | undefined;
    do {
      const query: [string, string][] = [["list-type", "2"], ["prefix", prefix]];
      if (token) query.push(["continuation-token", token]);
      const r = await call("GET", `/${cfg.bucket}`, { query });
      if (!r.ok) return fail("list", r);
      const xml = await r.text();
      for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const key = /<Key>([\s\S]*?)<\/Key>/.exec(m[1])?.[1];
        if (!key) continue;
        out.push({ key: key.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'"), size: Number(/<Size>(\d+)<\/Size>/.exec(m[1])?.[1] ?? 0), modifiedAt: Date.parse(/<LastModified>([^<]+)<\/LastModified>/.exec(m[1])?.[1] ?? "") || 0 });
      }
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1] : undefined;
    } while (token);
    return out;
  }

  return {
    async put(key, data) {
      const r = await call("PUT", objectPath(key), { body: data, headers: { "content-type": "application/pdf" } });
      if (!r.ok) await fail("upload", r);
    },
    async get(key) {
      const r = await call("GET", objectPath(key));
      if (r.status === 404) return null;
      if (!r.ok) return fail("download", r);
      return new Uint8Array(await r.arrayBuffer());
    },
    async delete(key) {
      const r = await call("DELETE", objectPath(key));
      if (!r.ok && r.status !== 404) await fail("delete", r);
    },
    list,
    async deletePrefix(prefix) {
      if (!/^u\/[0-9a-f-]{36}\/$/.test(prefix)) throw new Error("refusing to delete outside one user's prefix");
      for (const o of await list(prefix)) {
        const r = await call("DELETE", objectPath(o.key));
        if (!r.ok && r.status !== 404) await fail("delete", r);
      }
    },
    presign({ method, key, ttlSeconds, headers }) {
      const at = now();
      const signed = { ...(headers ?? {}) };
      const url = presignUrl(creds, { method, host, path: objectPath(key), headers: signed, expiresSeconds: ttlSeconds, now: at }, scheme);
      return { url, headers: signed, expiresAt: at.getTime() + ttlSeconds * 1000 };
    },
  };
}
