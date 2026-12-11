"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { importPdf, runExtraction, settleInterrupted, type ImportOutcome } from "@/lib/pdf-import";
import { leftoverIds } from "@/lib/pdf-lifecycle";
import { openIndexedDbStore, type PdfStore } from "@/lib/pdf-store";
import { asEngine, loadPdfjs, PDF_LOAD_OPTIONS } from "@/lib/pdfjs-browser";
import type { PdfSyncLocal } from "@/lib/store/pdf-sync";
import type { PdfFile, PdfId, SourceId } from "@/lib/types";

export type PdfLibraryStatus = "loading" | "ready" | "unavailable";

export interface PdfLibrary {
  status: PdfLibraryStatus;
  /** Why the library is unavailable, in plain language. */
  problem: string | null;
  files: PdfFile[];
  /** Pages read so far for files whose text is being extracted. */
  progress: Record<PdfId, { done: number; total: number }>;
  importFile: (file: File, sourceId: SourceId) => Promise<ImportOutcome>;
  removeFile: (id: PdfId) => Promise<boolean>;
  retryExtraction: (id: PdfId) => void;
  /** Ids of bytes or text stored without a file record. Reported only; removed only by cleanLeftovers (an explicit action). */
  leftovers: string[];
  cleanLeftovers: () => Promise<boolean>;
  readBytes: (id: PdfId) => Promise<ArrayBuffer | undefined>;
  readPages: (id: PdfId) => Promise<string[] | undefined>;
  /** What sync needs to read, add and remove files. Null until the store is open. */
  syncLocal: PdfSyncLocal | null;
}

/**
 * The PDF library: file records (metadata) held in state, and the bytes and extracted text read from IndexedDB on demand.
 * Opening is asynchronous, so `status` is "loading" first; evidence that points at a PDF is not called "removed" until it is "ready".
 */
export function usePdfLibrary(onChanged?: () => void): PdfLibrary {
  const changed = useRef(onChanged);
  useEffect(() => { changed.current = onChanged; });
  const [status, setStatus] = useState<PdfLibraryStatus>("loading");
  const [problem, setProblem] = useState<string | null>(null);
  const [files, setFiles] = useState<PdfFile[]>([]);
  const [progress, setProgress] = useState<Record<PdfId, { done: number; total: number }>>({});
  const [leftovers, setLeftovers] = useState<string[]>([]);
  const store = useRef<PdfStore | null>(null);
  const running = useRef(new Set<PdfId>());
  const alive = useRef(true);

  const upsert = useCallback((f: PdfFile) => setFiles((cur) => (cur.some((x) => x.id === f.id) ? cur.map((x) => (x.id === f.id ? f : x)) : [...cur, f])), []);

  const extract = useCallback(
    async (id: PdfId) => {
      const s = store.current;
      if (!s || running.current.has(id)) return;
      running.current.add(id);
      try {
        const engine = asEngine(await loadPdfjs());
        await runExtraction({ store: s, pdfjs: engine, loadOptions: PDF_LOAD_OPTIONS }, id, {
          onUpdate: (f) => alive.current && upsert(f),
          onProgress: (done, total) => alive.current && setProgress((p) => ({ ...p, [id]: { done, total } })),
          isCancelled: () => !alive.current,
        });
      } catch {
        // The engine itself could not be loaded (offline, blocked). Say so on the file instead of leaving it pending.
        const record = await s.getFile(id).catch(() => undefined);
        if (record && alive.current) {
          const failed: PdfFile = { ...record, extraction: { status: "failed", error: "The PDF reader could not be loaded, so the text was not read.", updatedAt: Date.now() } };
          await s.updateFile(failed).catch(() => {});
          upsert(failed);
        }
      } finally {
        running.current.delete(id);
        if (alive.current) setProgress((p) => { const { [id]: _done, ...rest } = p; void _done; return rest; });
      }
    },
    [upsert],
  );

  const refreshLeftovers = useCallback(async () => {
    const s = store.current;
    if (!s) return;
    try {
      const found = leftoverIds(await s.listKeys());
      if (alive.current) setLeftovers((cur) => (cur.join() === found.join() ? cur : found));
    } catch { /* reporting only: failing to look is not a problem to show */ }
  }, []);

  useEffect(() => {
    alive.current = true;
    openIndexedDbStore()
      .then(async (s) => {
        const listed = await s.listFiles();
        // A tab closed mid-extraction leaves "extracting" behind. Show it as failed so it can be retried.
        const settled = settleInterrupted(listed, Date.now());
        await Promise.all(settled.filter((f, i) => f !== listed[i]).map((f) => s.updateFile(f)));
        if (!alive.current) return;
        store.current = s;
        setFiles(settled);
        setStatus("ready");
        void refreshLeftovers();
      })
      .catch((err: unknown) => {
        if (!alive.current) return;
        setProblem(err instanceof Error ? err.message : "PDF storage is not available.");
        setStatus("unavailable");
      });
    return () => {
      alive.current = false;
    };
  }, [refreshLeftovers]);

  const importFile = useCallback(
    async (file: File, sourceId: SourceId): Promise<ImportOutcome> => {
      const s = store.current;
      if (!s) return { ok: false, reason: "storage", message: "PDF storage is not available in this browser." };
      let engine;
      try {
        engine = asEngine(await loadPdfjs());
      } catch {
        return { ok: false, reason: "invalid", message: "The PDF reader could not be loaded. Check your connection and try again." };
      }
      const bytes = await file.arrayBuffer();
      const out = await importPdf({ store: s, pdfjs: engine, loadOptions: PDF_LOAD_OPTIONS, now: Date.now() }, { name: file.name, size: file.size, type: file.type, bytes, sourceId });
      if (out.ok) {
        upsert(out.file);
        void extract(out.file.id); // in the background: the import is already complete and usable
        changed.current?.();
      }
      return out;
    },
    [extract, upsert],
  );

  const removeFile = useCallback(async (id: PdfId) => {
    const s = store.current;
    if (!s) return false;
    try {
      await s.deleteFile(id);
    } catch {
      return false;
    }
    setFiles((cur) => cur.filter((f) => f.id !== id));
    void refreshLeftovers();
    changed.current?.();
    return true;
  }, [refreshLeftovers]);

  const cleanLeftovers = useCallback(async () => {
    const s = store.current;
    if (!s) return false;
    try {
      await s.deleteLeftovers(leftovers);
    } catch {
      return false;
    }
    await refreshLeftovers();
    return true;
  }, [leftovers, refreshLeftovers]);

  const retryExtraction = useCallback((id: PdfId) => void extract(id), [extract]);
  const readBytes = useCallback((id: PdfId) => store.current?.getBytes(id) ?? Promise.resolve(undefined), []);
  const readPages = useCallback((id: PdfId) => store.current?.getPages(id) ?? Promise.resolve(undefined), []);

  const syncLocal = useMemo<PdfSyncLocal | null>(
    () =>
      status !== "ready" ? null : {
        list: async () => (await store.current?.listFiles()) ?? [],
        bytes: async (id) => store.current?.getBytes(id),
        add: async (file, bytes) => {
          await store.current?.putFile(file, bytes);
          if (alive.current) upsert(file);
          void extract(file.id);
        },
        remove: async (id) => {
          await store.current?.deleteFile(id);
          if (alive.current) setFiles((cur) => cur.filter((f) => f.id !== id));
        },
      },
    [status, upsert, extract],
  );

  return useMemo(
    () => ({ status, problem, files, progress, importFile, removeFile, retryExtraction, leftovers, cleanLeftovers, readBytes, readPages, syncLocal }),
    [status, problem, files, progress, importFile, removeFile, retryExtraction, leftovers, cleanLeftovers, readBytes, readPages, syncLocal],
  );
}
