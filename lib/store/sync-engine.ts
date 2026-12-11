import type { PullResult, PushResult, WireLibrary } from "../sync/wire";
import type { ApiResult } from "./cloud-client";
import type { LocalLibrary } from "./cloud";
import { applyPull, applyPushResult, emptySyncState, planPush, type SyncResult, type SyncState } from "./sync";

/**
 * One sync pass: pull, push, pull again until nothing is left to send (at most `maxRounds`). The network calls are awaited; every
 * read-merge-write of the library happens in one synchronous step, so edits made while a request is in flight are never overwritten.
 */

export interface SyncApi {
  pull(cursor: number): Promise<ApiResult<PullResult>>;
  push(lib: WireLibrary): Promise<ApiResult<PushResult>>;
}
export interface SyncHost {
  /** The library as it is right now, unsaved editor text included. */
  getLibrary(): LocalLibrary;
  /** Replaces the library. Called only with the result of a merge made from `getLibrary()` in the same tick. */
  applyLibrary(next: LocalLibrary, info: { changedDocuments: string[]; conflictedCopies: { id: string; copyId: string }[] }): void;
  loadState(): SyncState;
  saveState(s: SyncState): void;
  now(): number;
}
export type SyncOutcome =
  | { ok: true; received: number; sent: number; conflictedCopies: number; rounds: number }
  | { ok: false; kind: "offline" | "unauthorized" | "failed"; message: string };

const failure = (r: Extract<ApiResult<unknown>, { ok: false }>): SyncOutcome => ({
  ok: false,
  kind: r.status === 0 ? "offline" : r.status === 401 ? "unauthorized" : "failed",
  message: r.status === 401 ? "Your session has ended. Sign in again to keep syncing." : r.message,
});

export async function syncOnce(api: SyncApi, host: SyncHost, maxRounds = 4): Promise<SyncOutcome> {
  let state = host.loadState() ?? emptySyncState();
  let received = 0, sent = 0, copies = 0, rounds = 0;
  const commit = (r: SyncResult) => {
    state = r.state;
    host.saveState(state);
    received += r.received;
    copies += r.conflictedCopies.length;
    if (JSON.stringify(r.library) !== JSON.stringify(host.getLibrary()) || r.conflictedCopies.length) host.applyLibrary(r.library, { changedDocuments: r.changedDocuments, conflictedCopies: r.conflictedCopies });
  };
  for (; rounds < maxRounds; rounds++) {
    const pulled = await api.pull(state.cursor);
    if (!pulled.ok) return failure(pulled);
    commit(applyPull(host.getLibrary(), pulled.value, state, host.now()));

    const plan = planPush(host.getLibrary(), state, host.now());
    if (!plan.chunks.length) break;
    for (const chunk of plan.chunks) {
      const r = await api.push(chunk);
      if (!r.ok) return failure(r);
      sent += Object.values(chunk).reduce((n, l) => n + l.length, 0) - r.value.conflicts.length;
      commit(applyPushResult(host.getLibrary(), state, plan.sent, chunk, r.value.conflicts, host.now()));
    }
  }
  // A final pull records the revisions of what was just pushed, so the next edit is based on the right revision.
  const last = await api.pull(state.cursor);
  if (!last.ok) return failure(last);
  commit(applyPull(host.getLibrary(), last.value, state, host.now()));
  state = { ...state, lastSyncAt: host.now() };
  host.saveState(state);
  return { ok: true, received, sent, conflictedCopies: copies, rounds: rounds + 1 };
}
