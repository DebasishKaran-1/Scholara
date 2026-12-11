import "server-only";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";
import { createR2ObjectStore } from "./r2";

/**
 * Where uploaded files live (roadmap 3.7). An interface so a hosted object store can replace the filesystem later without touching
 * the routes. The only implementation now is a directory on the server's disk: no paid service. Keys are built by `pdfKey` from the
 * verified user id and a validated file id; nothing a client sends is ever used as a path.
 */
export interface ObjectStore {
  put(key: string, data: Uint8Array): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<void>;
  /** Removes everything under a prefix such as `u/<user id>/` (account deletion). */
  deletePrefix(prefix: string): Promise<void>;
  /** Objects under a prefix, for orphan cleanup. */
  list(prefix: string): Promise<ObjectInfo[]>;
  /**
   * Optional: a time-limited URL the browser can use directly, so file bytes need not pass through the server. Absent for the
   * filesystem store; the routes then stream the bytes themselves. `headers` must be sent by the client exactly as given.
   */
  presign?(req: { method: "GET" | "PUT"; key: string; ttlSeconds: number; headers?: Record<string, string> }): { url: string; headers: Record<string, string>; expiresAt: number };
}
export interface ObjectInfo {
  key: string;
  size: number;
  modifiedAt: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FILE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
export const isFileId = (id: string): boolean => FILE_ID.test(id) && !/^\.+$/.test(id);

export function pdfKey(userId: string, fileId: string): string {
  if (!UUID.test(userId) || !isFileId(fileId)) throw new Error("invalid object key");
  return `u/${userId}/pdf/${encodeURIComponent(fileId)}`;
}
export const userPrefix = (userId: string): string => {
  if (!UUID.test(userId)) throw new Error("invalid object key");
  return `u/${userId}/`;
};

export function createFsObjectStore(root: string): ObjectStore {
  const base = resolve(root);
  const pathOf = (key: string): string => {
    const p = resolve(join(base, key));
    if (!p.startsWith(base + sep)) throw new Error("invalid object key");
    return p;
  };
  return {
    async put(key, data) {
      const p = pathOf(key);
      await mkdir(dirname(p), { recursive: true, mode: 0o700 });
      const tmp = `${p}.${randomBytes(6).toString("hex")}.tmp`;
      await writeFile(tmp, data, { mode: 0o600 });
      await rename(tmp, p); // readers never see a half-written file
    },
    async get(key) {
      try {
        return new Uint8Array(await readFile(pathOf(key)));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw e;
      }
    },
    async delete(key) {
      await rm(pathOf(key), { force: true });
    },
    async list(prefix) {
      const out: ObjectInfo[] = [];
      const walk = async (rel: string): Promise<void> => {
        let names: import("node:fs").Dirent[];
        try { names = await readdir(pathOf(rel), { withFileTypes: true }); } catch { return; }
        for (const d of names) {
          const k = `${rel}/${d.name}`;
          if (d.isDirectory()) await walk(k);
          else if (!d.name.endsWith(".tmp")) { const st = await stat(pathOf(k)); out.push({ key: k, size: st.size, modifiedAt: st.mtimeMs }); }
        }
      };
      await walk(prefix.replace(/\/$/, ""));
      return out;
    },
    async deletePrefix(prefix) {
      const p = pathOf(prefix.replace(/\/$/, ""));
      if (p === base) throw new Error("refusing to delete the root");
      await rm(p, { recursive: true, force: true });
    },
  };
}
export const exists = async (root: string, key: string): Promise<boolean> => stat(join(resolve(root), key)).then(() => true, () => false);

/** SCHOLARA_OBJECT_STORE=none: no cloud PDF storage (for hosts without a disk and without a free object store). PDFs stay on each device. */
export const storageEnabled = (): boolean => process.env.SCHOLARA_OBJECT_STORE !== "none";
const noStore: ObjectStore = { async put() { throw new Error("object storage is disabled"); }, async get() { return null; }, async delete() {}, async deletePrefix() {}, async list() { return []; } };

let shared: ObjectStore | undefined;
/** R2 when its four variables are set (private bucket, server-side credentials); otherwise a directory on the server's disk. */
export function getObjectStore(): ObjectStore {
  if (shared) return shared;
  const e = process.env;
  if (!storageEnabled()) return (shared = noStore);
  if (e.R2_ACCOUNT_ID && e.R2_BUCKET && e.R2_ACCESS_KEY_ID && e.R2_SECRET_ACCESS_KEY) {
    shared = createR2ObjectStore({ accountId: e.R2_ACCOUNT_ID, bucket: e.R2_BUCKET, accessKeyId: e.R2_ACCESS_KEY_ID, secretAccessKey: e.R2_SECRET_ACCESS_KEY, endpoint: e.R2_ENDPOINT || undefined });
  } else shared = createFsObjectStore(e.SCHOLARA_OBJECT_DIR ?? join(process.cwd(), ".local", "objects"));
  return shared;
}
export const setObjectStore = (s: ObjectStore | undefined): void => { shared = s; };
