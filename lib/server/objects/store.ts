import "server-only";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";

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
    async deletePrefix(prefix) {
      const p = pathOf(prefix.replace(/\/$/, ""));
      if (p === base) throw new Error("refusing to delete the root");
      await rm(p, { recursive: true, force: true });
    },
  };
}
export const exists = async (root: string, key: string): Promise<boolean> => stat(join(resolve(root), key)).then(() => true, () => false);

let shared: ObjectStore | undefined;
export const getObjectStore = (): ObjectStore => (shared ??= createFsObjectStore(process.env.SCHOLARA_OBJECT_DIR ?? join(process.cwd(), ".local", "objects")));
export const setObjectStore = (s: ObjectStore | undefined): void => { shared = s; };
