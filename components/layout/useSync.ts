"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { cloud, filesApi } from "@/lib/store/cloud-client";
import type { LocalLibrary } from "@/lib/store/cloud";
import { syncOnce, type SyncApi } from "@/lib/store/sync-engine";
import { emptySyncState, type SyncState } from "@/lib/store/sync";
import { syncPdfs, type PdfSyncLocal } from "@/lib/store/pdf-sync";
import { sha256Hex } from "@/lib/pdf-import";

/**
 * Background sync (M6-D). Off until the user turns it on in Account and backup. While on: syncs at start, a few seconds after the
 * last edit, when the tab becomes visible, when the network returns, and once a minute. Failures retry with growing delays.
 * The workspace keeps working at all times; sync only ever reads and replaces the library through the two callbacks.
 */

export type SyncStatus = "off" | "syncing" | "synced" | "offline" | "failed" | "unauthorized";
export const SYNC_ACCOUNT_KEY = "scholara:sync:account";
const stateKey = (id: string) => `scholara:sync:state:${id}`;
const pdfKey = (id: string) => `scholara:sync:pdfs:${id}`;

const api: SyncApi = { pull: (c) => cloud.pull(c), push: (l) => cloud.push(l) };

interface Host {
  getLibrary: () => LocalLibrary;
  applyLibrary: (next: LocalLibrary, info: { changedDocuments: string[]; conflictedCopies: { id: string; copyId: string }[] }) => void;
  onConflicts?: (n: number) => void;
  /** The device's PDF store, once open. Files are synced after the library. */
  pdf?: PdfSyncLocal | null;
}

export function useSync(host: Host) {
  const [accountId, setAccountId] = useState<string | null>(null);
  const [status, setStatus] = useState<SyncStatus>("off");
  const [message, setMessage] = useState("");
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null);
  const hostRef = useRef(host);
  useEffect(() => { hostRef.current = host; });
  const running = useRef(false);
  const again = useRef(false);
  const failures = useRef(0);
  const retry = useRef<ReturnType<typeof setTimeout>>(undefined);
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined);
  const idRef = useRef<string | null>(null);
  const runRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    const id = window.localStorage.getItem(SYNC_ACCOUNT_KEY);
    idRef.current = id;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAccountId(id);
    if (id) setStatus("syncing");
  }, []);

  const run = useCallback(async () => {
    const id = idRef.current;
    if (!id) return;
    if (running.current) { again.current = true; return; }
    if (typeof navigator !== "undefined" && navigator.onLine === false) { setStatus("offline"); setMessage("You are offline. Changes are saved on this device and will sync when you are back online."); return; }
    running.current = true;
    clearTimeout(retry.current);
    setStatus("syncing");
    try {
      const outcome = await syncOnce(api, {
        getLibrary: () => hostRef.current.getLibrary(),
        applyLibrary: (n, i) => hostRef.current.applyLibrary(n, i),
        loadState: (): SyncState => { try { const raw = window.localStorage.getItem(stateKey(id)); return raw ? (JSON.parse(raw) as SyncState) : emptySyncState(); } catch { return emptySyncState(); } },
        saveState: (s) => { try { window.localStorage.setItem(stateKey(id), JSON.stringify(s)); } catch { /* storage full: the next pass redoes the work */ } },
        now: () => Date.now(),
      });
      if (idRef.current !== id) return; // sync was turned off meanwhile
      let pdfNote = "";
      if (outcome.ok && hostRef.current.pdf) {
        let known: Record<string, string> = {};
        try { known = JSON.parse(window.localStorage.getItem(pdfKey(id)) ?? "{}"); } catch { /* start again */ }
        const r = await syncPdfs({ ...filesApi }, hostRef.current.pdf, known, sha256Hex, Date.now());
        if (idRef.current !== id) return;
        try { window.localStorage.setItem(pdfKey(id), JSON.stringify(r.known)); } catch { /* storage full */ }
        if (r.offline) { setStatus("offline"); setMessage("The server could not be reached while syncing files."); retry.current = setTimeout(() => void runRef.current(), 15_000); return; }
        if (r.unauthorized) { setStatus("unauthorized"); setMessage("Your session has ended. Sign in again to keep syncing."); return; }
        pdfNote = r.problems.join(" ");
        if (r.downloaded) pdfNote = `${r.downloaded} PDF file(s) arrived from your account. ${pdfNote}`.trim();
      }
      if (outcome.ok) {
        failures.current = 0;
        setStatus("synced");
        setLastSyncAt(Date.now());
        setMessage(`${outcome.conflictedCopies ? `${outcome.conflictedCopies} document(s) were edited on two devices. Both versions were kept; look for “(conflicted copy)”. ` : ""}${pdfNote}`.trim());
        if (outcome.conflictedCopies) hostRef.current.onConflicts?.(outcome.conflictedCopies);
      } else {
        failures.current++;
        setStatus(outcome.kind);
        setMessage(outcome.message);
        if (outcome.kind !== "unauthorized") retry.current = setTimeout(() => void runRef.current(), Math.min(300_000, 5_000 * 2 ** Math.min(failures.current - 1, 6)));
      }
    } finally {
      running.current = false;
      if (again.current) { again.current = false; void runRef.current(); }
    }
  }, []);

  useEffect(() => { runRef.current = run; }, [run]);

  useEffect(() => {
    if (!accountId) return;
    const first = setTimeout(() => void run(), 0);
    const onOnline = () => { failures.current = 0; void run(); };
    const onOffline = () => { setStatus("offline"); setMessage("You are offline. Changes are saved on this device and will sync when you are back online."); };
    const onVisible = () => document.visibilityState === "visible" && void run();
    const timer = setInterval(() => document.visibilityState === "visible" && void run(), 60_000);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      clearTimeout(retry.current);
      clearTimeout(debounce.current);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [accountId, run]);

  /** Call after a local edit has been saved. Waits for the user to pause before syncing. */
  const notifyChange = useCallback(() => {
    if (!idRef.current) return;
    setStatus((cur) => (cur === "synced" ? "syncing" : cur)); // a change is waiting: do not claim to be up to date
    clearTimeout(debounce.current);
    debounce.current = setTimeout(() => void run(), 3_000);
  }, [run]);

  const enable = useCallback((id: string) => {
    window.localStorage.setItem(SYNC_ACCOUNT_KEY, id);
    idRef.current = id;
    failures.current = 0;
    setAccountId(id);
    setStatus("syncing");
  }, []);
  const disable = useCallback(() => {
    const id = idRef.current;
    window.localStorage.removeItem(SYNC_ACCOUNT_KEY);
    if (id) { window.localStorage.removeItem(stateKey(id)); window.localStorage.removeItem(pdfKey(id)); }
    idRef.current = null;
    clearTimeout(retry.current);
    clearTimeout(debounce.current);
    setAccountId(null);
    setStatus("off");
    setMessage("");
  }, []);

  return { enabledFor: accountId, status, message, lastSyncAt, notifyChange, syncNow: run, enable, disable };
}
export type SyncController = ReturnType<typeof useSync>;
