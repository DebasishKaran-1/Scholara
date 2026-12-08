import type { PdfFile, PdfId } from "./types";

/**
 * Where imported PDFs live. Bytes, metadata and extracted text are kept in IndexedDB (localStorage is a few megabytes of
 * strings and cannot hold files), apart from the library, evidence and documents in the main localStorage payload.
 * The relationship goes one way: a PdfFile names its source id; sources and evidence never contain file data.
 */

export interface PdfStore {
  listFiles(): Promise<PdfFile[]>;
  getFile(id: PdfId): Promise<PdfFile | undefined>;
  /** Undefined when the bytes are not there (the record may still be). */
  getBytes(id: PdfId): Promise<ArrayBuffer | undefined>;
  /** Writes the record and the bytes together or not at all. */
  putFile(file: PdfFile, bytes: ArrayBuffer): Promise<void>;
  /** Replaces the metadata record only. Bytes and text are untouched. */
  updateFile(file: PdfFile): Promise<void>;
  /** One entry per page, index 0 = page 1. */
  putPages(id: PdfId, pages: string[]): Promise<void>;
  getPages(id: PdfId): Promise<string[] | undefined>;
  /** Removes the record, the bytes and the text together. Nothing else (sources, evidence, citations) is touched. */
  deleteFile(id: PdfId): Promise<void>;
  /** Every key in each store, to find data that has no file record. Reads only. */
  listKeys(): Promise<{ files: string[]; bytes: string[]; text: string[] }>;
  /** Removes bytes and text stored under ids that have NO file record. A file record is never touched by this. */
  deleteLeftovers(ids: string[]): Promise<void>;
}

export class PdfStoreError extends Error {
  constructor(message: string, readonly kind: "quota" | "unavailable" | "failed") {
    super(message);
    this.name = "PdfStoreError";
  }
}

/** In-memory store. Used by the unit tests, and as a stand-in where IndexedDB is not available. */
export function createMemoryStore(): PdfStore & { clear(): void } {
  const files = new Map<PdfId, PdfFile>();
  const bytes = new Map<PdfId, ArrayBuffer>();
  const pages = new Map<PdfId, string[]>();
  return {
    listFiles: async () => [...files.values()],
    getFile: async (id) => files.get(id),
    getBytes: async (id) => bytes.get(id)?.slice(0),
    putFile: async (file, data) => {
      files.set(file.id, file);
      bytes.set(file.id, data.slice(0));
    },
    updateFile: async (file) => {
      if (files.has(file.id)) files.set(file.id, file);
    },
    putPages: async (id, p) => {
      pages.set(id, [...p]);
    },
    getPages: async (id) => pages.get(id),
    deleteFile: async (id) => {
      files.delete(id);
      bytes.delete(id);
      pages.delete(id);
    },
    listKeys: async () => ({ files: [...files.keys()], bytes: [...bytes.keys()], text: [...pages.keys()] }),
    deleteLeftovers: async (ids) => {
      for (const id of ids) {
        if (files.has(id)) continue; // never touches a file that has a record
        bytes.delete(id);
        pages.delete(id);
      }
    },
    clear: () => {
      files.clear();
      bytes.clear();
      pages.clear();
    },
  };
}

export const DB_NAME = "scholara-files";
const DB_VERSION = 1;
const FILES = "files";
const BYTES = "bytes";
const TEXT = "text";

const toError = (err: unknown, fallback: string): PdfStoreError => {
  const name = typeof err === "object" && err !== null && "name" in err ? String((err as { name: unknown }).name) : "";
  if (name === "QuotaExceededError") return new PdfStoreError("The browser has no space left for this file.", "quota");
  return new PdfStoreError(fallback, "failed");
};

const request = <T,>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

/** Runs `work` inside one transaction and resolves when the transaction has committed (not merely when requests finish). */
function inTransaction<T>(db: IDBDatabase, stores: string[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => Promise<T> | T): Promise<T> {
  return new Promise((resolve, reject) => {
    let result: T;
    let tx: IDBTransaction;
    try {
      tx = db.transaction(stores, mode);
    } catch (err) {
      reject(toError(err, "The PDF store could not be opened."));
      return;
    }
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(toError(tx.error, "The PDF store could not be written."));
    tx.onabort = () => reject(toError(tx.error, "The PDF store could not be written."));
    Promise.resolve(work(tx)).then((r) => { result = r; }, (err) => { reject(toError(err, "The PDF store failed.")); try { tx.abort(); } catch { /* already finished */ } });
  });
}

/** Opens (and on first use creates) the IndexedDB store. Rejects with kind "unavailable" when IndexedDB cannot be used. */
export function openIndexedDbStore(name = DB_NAME): Promise<PdfStore> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new PdfStoreError("This browser does not provide IndexedDB, so PDFs cannot be stored.", "unavailable"));
      return;
    }
    let open: IDBOpenDBRequest;
    try {
      open = indexedDB.open(name, DB_VERSION);
    } catch {
      reject(new PdfStoreError("PDF storage is blocked in this browser (a private window can do this).", "unavailable"));
      return;
    }
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES, { keyPath: "id" });
      if (!db.objectStoreNames.contains(BYTES)) db.createObjectStore(BYTES);
      if (!db.objectStoreNames.contains(TEXT)) db.createObjectStore(TEXT);
    };
    open.onerror = () => reject(new PdfStoreError("PDF storage could not be opened in this browser.", "unavailable"));
    open.onblocked = () => reject(new PdfStoreError("PDF storage is blocked by another open tab. Close it and reload.", "unavailable"));
    open.onsuccess = () => {
      const db = open.result;
      db.onversionchange = () => db.close();
      resolve({
        listFiles: () => inTransaction(db, [FILES], "readonly", (tx) => request(tx.objectStore(FILES).getAll() as IDBRequest<PdfFile[]>)),
        getFile: (id) => inTransaction(db, [FILES], "readonly", (tx) => request(tx.objectStore(FILES).get(id) as IDBRequest<PdfFile | undefined>)),
        getBytes: (id) => inTransaction(db, [BYTES], "readonly", (tx) => request(tx.objectStore(BYTES).get(id) as IDBRequest<ArrayBuffer | undefined>)),
        putFile: (file, data) =>
          inTransaction(db, [FILES, BYTES], "readwrite", (tx) => {
            tx.objectStore(FILES).put(file);
            tx.objectStore(BYTES).put(data, file.id);
          }),
        updateFile: (file) =>
          inTransaction(db, [FILES], "readwrite", async (tx) => {
            // Only an existing record is updated, so a late status write cannot bring back a removed file.
            if (await request(tx.objectStore(FILES).getKey(file.id))) tx.objectStore(FILES).put(file);
          }),
        putPages: (id, pages) =>
          inTransaction(db, [FILES, TEXT], "readwrite", async (tx) => {
            if (await request(tx.objectStore(FILES).getKey(id))) tx.objectStore(TEXT).put(pages, id);
          }),
        getPages: (id) => inTransaction(db, [TEXT], "readonly", (tx) => request(tx.objectStore(TEXT).get(id) as IDBRequest<string[] | undefined>)),
        deleteFile: (id) =>
          inTransaction(db, [FILES, BYTES, TEXT], "readwrite", (tx) => {
            tx.objectStore(FILES).delete(id);
            tx.objectStore(BYTES).delete(id);
            tx.objectStore(TEXT).delete(id);
          }),
        listKeys: () =>
          inTransaction(db, [FILES, BYTES, TEXT], "readonly", async (tx) => ({
            files: (await request(tx.objectStore(FILES).getAllKeys())).map(String),
            bytes: (await request(tx.objectStore(BYTES).getAllKeys())).map(String),
            text: (await request(tx.objectStore(TEXT).getAllKeys())).map(String),
          })),
        deleteLeftovers: (ids) =>
          inTransaction(db, [FILES, BYTES, TEXT], "readwrite", async (tx) => {
            for (const id of ids) {
              // Checked inside the transaction, so a file that exists is never touched.
              if (await request(tx.objectStore(FILES).getKey(id))) continue;
              tx.objectStore(BYTES).delete(id);
              tx.objectStore(TEXT).delete(id);
            }
          }),
      });
    };
  });
}
