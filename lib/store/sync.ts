import type { Project, Source } from "../types";
import { emptyWire, WIRE_KEYS, type DocumentConflict, type PullResult, type WireDocument, type WireLibrary } from "../sync/wire";
import { localToWire, type LocalLibrary } from "./cloud";

/**
 * Continuous sync, pure part (M6-D client). No network, no storage, no clock unless passed in.
 *
 * Each record has a key ("documents:d1") and a fingerprint of its content. `SyncState.synced[key]` is the fingerprint both sides
 * agreed on last time, plus a small stub used to send a deletion. A record is "changed locally" when its fingerprint differs from
 * that; absent from the library but present in `synced` means "deleted locally". Rules:
 *  - remote change, local unchanged: take the remote record. Remote deletion, local unchanged: delete locally.
 *  - local change, remote unchanged: push it.
 *  - both changed, documents: the remote text is kept as a separate "(conflicted copy)" document, the local text stays, and the
 *    local text is then pushed on top of the server's revision. Neither text is lost and nothing is overwritten silently.
 *  - both changed, other records: the later `updatedAt` wins (these are small structured records, not writing).
 *  - remote deletion, local changed: the local record is kept and re-created on the server. Deletion never beats an edit.
 *  - local deletion, remote changed: the record stays deleted locally and the deletion is pushed (the server keeps the tombstone).
 */

export type SyncKind = Exclude<keyof WireLibrary, "pdfFiles">;
export const SYNC_KINDS: readonly SyncKind[] = ["projects", "documents", "sources", "attachments", "evidence", "evidenceLinks"];

export interface SyncedEntry {
  fp: string;
  /** The record without bulky content, enough to send a deletion. */
  stub: Record<string, unknown>;
}
export interface SyncState {
  cursor: number;
  synced: Record<string, SyncedEntry>;
  /** Server revision each document was last seen at (sent as baseRev). */
  revs: Record<string, number>;
  lastSyncAt?: number;
}
export const emptySyncState = (): SyncState => ({ cursor: 0, synced: {}, revs: {} });

type AnyRec = Record<string, unknown> & { deletedAt?: number; rev?: number };

export function keyOf(kind: SyncKind, r: AnyRec): string {
  switch (kind) {
    case "attachments": return `${kind}:${r.documentId}|${r.sourceId}`;
    case "evidenceLinks": return `${kind}:${r.documentId}|${r.evidenceId}`;
    default: return `${kind}:${r.id}`;
  }
}

/** 53-bit string hash (cyrb53). Used for change detection and conflict-copy ids, not for security. */
export function hash53(str: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const strip = (r: AnyRec): AnyRec => {
  const { rev: _r, baseRev: _b, deletedAt: _d, ...rest } = r as AnyRec & { baseRev?: number };
  void _r; void _b; void _d;
  return rest;
};

export function fingerprint(kind: SyncKind, r: AnyRec): string {
  switch (kind) {
    case "projects": return hash53(String(r.name));
    case "documents": return hash53(`${r.projectId}\n${r.title}\n${r.content}`);
    case "attachments":
    case "evidenceLinks": return "link"; // a link is present or absent; its timestamp is not content
    default: {
      const { updatedAt: _u, createdAt: _c, ...rest } = strip(r);
      void _u; void _c;
      return hash53(stable(rest));
    }
  }
}
const stampOf = (r: AnyRec): number => Number(r.updatedAt ?? r.addedAt ?? 0);
const stubOf = (kind: SyncKind, r: AnyRec): Record<string, unknown> => (kind === "documents" ? { ...strip(r), content: "" } : strip(r));

const index = (lib: WireLibrary, kind: SyncKind): Map<string, AnyRec> => new Map((lib[kind] as unknown as AnyRec[]).map((r) => [keyOf(kind, r), r]));

export interface SyncResult {
  library: LocalLibrary;
  state: SyncState;
  /** Documents that now exist because two devices edited the same one. */
  conflictedCopies: { id: string; copyId: string }[];
  /** Ids of documents whose text changed because of the remote side. */
  changedDocuments: string[];
  /** Number of records taken from the server. */
  received: number;
}

/** Rebuilds the local library from wire records, keeping the order the user already has. */
export function wireToLocal(w: WireLibrary, prev: LocalLibrary): LocalLibrary {
  const order = <T extends { id: string }>(items: T[], before: { id: string }[]): T[] => {
    const pos = new Map(before.map((x, i) => [x.id, i]));
    return [...items].sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9));
  };
  const docOrder = new Map(prev.projects.flatMap((p) => p.documents.map((d, i) => [d.id, i] as const)));
  const projs: Project[] = order(w.projects.map((p) => ({ id: p.id, name: p.name, documents: [] as Project["documents"] })), prev.projects);
  const byId = new Map(projs.map((p) => [p.id, p]));
  for (const d of w.documents) {
    let p = byId.get(d.projectId);
    if (!p) {
      p = { id: d.projectId, name: "Recovered project", documents: [] };
      projs.push(p);
      byId.set(p.id, p);
    }
    p.documents.push({ id: d.id, projectId: d.projectId, title: d.title, content: d.content, createdAt: d.createdAt, updatedAt: d.updatedAt });
  }
  for (const p of projs) p.documents.sort((a, b) => (docOrder.get(a.id) ?? 1e9) - (docOrder.get(b.id) ?? 1e9) || a.createdAt - b.createdAt);
  const clean = <T extends object>(l: T[]): T[] => l.map((x) => strip(x as AnyRec) as unknown as T);
  return {
    projects: projs,
    sources: order(clean(w.sources) as Source[], prev.sources),
    attachments: clean(w.attachments),
    evidence: order(clean(w.evidence) as LocalLibrary["evidence"], prev.evidence),
    evidenceLinks: clean(w.evidenceLinks),
  };
}

/** Applies what the server sent. Pure; the caller stores `library` and `state` together. */
export function applyPull(local: LocalLibrary, pulled: PullResult, state: SyncState, now: number): SyncResult {
  const st: SyncState = { ...state, synced: { ...state.synced }, revs: { ...state.revs }, cursor: Math.max(state.cursor, pulled.cursor) };
  const work = localToWire(local);
  const maps = Object.fromEntries(SYNC_KINDS.map((k) => [k, index(work, k)])) as Record<SyncKind, Map<string, AnyRec>>;
  const conflictedCopies: SyncResult["conflictedCopies"] = [];
  const changedDocuments: string[] = [];
  let received = 0;

  for (const kind of SYNC_KINDS) {
    for (const r of pulled[kind] as unknown as AnyRec[]) {
      const k = keyOf(kind, r);
      const m = maps[kind];
      const l = m.get(k);
      const sy = st.synced[k];
      if (kind === "documents" && r.rev !== undefined) st.revs[k] = r.rev;
      const tomb = r.deletedAt !== undefined;
      const accept = () => { m.set(k, strip(r)); st.synced[k] = { fp: fingerprint(kind, r), stub: stubOf(kind, r) }; received++; if (kind === "documents") changedDocuments.push(String(r.id)); };
      if (!l) {
        if (tomb) { delete st.synced[k]; continue; }
        if (sy) continue; // deleted here, the deletion is still waiting to be sent
        accept();
        continue;
      }
      const changedLocal = !sy || sy.fp !== fingerprint(kind, l);
      if (tomb) {
        if (!changedLocal) { m.delete(k); delete st.synced[k]; received++; if (kind === "documents") changedDocuments.push(String(r.id)); }
        else if ("updatedAt" in l) l.updatedAt = Math.max(Number(l.updatedAt), now); // an edit beats a deletion: make it newer so the server accepts it
        else if ("addedAt" in l) l.addedAt = Math.max(Number(l.addedAt), now);
        continue;
      }
      if (sy && fingerprint(kind, r) === sy.fp) continue; // the server still holds what we last agreed on (often our own push echoed back)
      const same = fingerprint(kind, r) === fingerprint(kind, l);
      if (same) { st.synced[k] = { fp: fingerprint(kind, r), stub: stubOf(kind, r) }; continue; }
      if (!changedLocal) { accept(); continue; }
      if (kind === "documents") {
        const copyId = `${r.id}-conflict-${hash53(`${r.title}\n${r.content}`)}`;
        const ck = keyOf("documents", { id: copyId });
        if (!m.has(ck) && !st.synced[ck]) {
          m.set(ck, { id: copyId, projectId: r.projectId, title: `${String(r.title)} (conflicted copy)`, content: r.content, createdAt: r.createdAt, updatedAt: now });
          conflictedCopies.push({ id: String(r.id), copyId });
          changedDocuments.push(copyId);
        }
        continue; // local text stays; it is pushed on top of the server revision recorded above
      }
      if (stampOf(r) > stampOf(l)) accept();
    }
  }
  const merged: WireLibrary = { ...emptyWire(), pdfFiles: [] };
  for (const kind of SYNC_KINDS) (merged as unknown as Record<string, AnyRec[]>)[kind] = [...maps[kind].values()];
  return { library: wireToLocal(merged, local), state: st, conflictedCopies, changedDocuments, received };
}

export interface PushPlan {
  /** Chunks small enough for one request each. */
  chunks: WireLibrary[];
  /** key -> fingerprint of what was put in the chunks (null for a deletion). */
  sent: Map<string, string | null>;
}

/** What has to go to the server: changed or new records, and a tombstone for everything deleted here. */
export function planPush(local: LocalLibrary, state: SyncState, now: number, chunkSize = { documents: 40, other: 400 }): PushPlan {
  const work = localToWire(local);
  const sent = new Map<string, string | null>();
  const out: Record<SyncKind, AnyRec[]> = { projects: [], documents: [], sources: [], attachments: [], evidence: [], evidenceLinks: [] };
  for (const kind of SYNC_KINDS) {
    const present = new Set<string>();
    for (const r of work[kind] as unknown as AnyRec[]) {
      const k = keyOf(kind, r);
      present.add(k);
      const fp = fingerprint(kind, r);
      if (state.synced[k]?.fp === fp) continue;
      out[kind].push(kind === "documents" && state.revs[k] !== undefined ? { ...r, baseRev: state.revs[k] } : r);
      sent.set(k, fp);
    }
    for (const [k, e] of Object.entries(state.synced)) {
      if (!k.startsWith(`${kind}:`) || present.has(k)) continue;
      const stub: AnyRec = { ...e.stub, deletedAt: now };
      if ("updatedAt" in stub) stub.updatedAt = now;
      if (kind === "documents" && state.revs[k] !== undefined) (stub as AnyRec & { baseRev?: number }).baseRev = state.revs[k];
      out[kind].push(stub);
      sent.set(k, null);
    }
  }
  const chunks: WireLibrary[] = [];
  const add = (kind: SyncKind, rec: AnyRec) => {
    let c = chunks.at(-1);
    const size = (c: WireLibrary) => c.documents.length * (chunkSize.other / chunkSize.documents) + c.projects.length + c.sources.length + c.attachments.length + c.evidence.length + c.evidenceLinks.length;
    if (!c || size(c) >= chunkSize.other) { c = emptyWire(); chunks.push(c); }
    (c[kind] as unknown as AnyRec[]).push(rec);
  };
  // Parents before children, so a chunk that fails halfway never leaves a document without its project.
  for (const kind of SYNC_KINDS) for (const rec of out[kind]) add(kind, rec);
  return { chunks, sent };
}

/**
 * Records the outcome of a push. Records pushed unchanged are marked as agreed; records edited while the request was in flight
 * stay changed so the next round sends them. A document the server refused becomes a conflicted copy of the server's text.
 */
export function applyPushResult(local: LocalLibrary, state: SyncState, sent: Map<string, string | null>, chunk: WireLibrary, conflicts: DocumentConflict[], now: number): SyncResult {
  const st: SyncState = { ...state, synced: { ...state.synced }, revs: { ...state.revs } };
  const refused = new Set(conflicts.map((c) => keyOf("documents", { id: c.id })));
  const work = localToWire(local);
  const current = Object.fromEntries(SYNC_KINDS.map((k) => [k, index(work, k)])) as Record<SyncKind, Map<string, AnyRec>>;
  const conflictedCopies: SyncResult["conflictedCopies"] = [];
  const changedDocuments: string[] = [];
  for (const kind of SYNC_KINDS) {
    for (const r of chunk[kind] as unknown as AnyRec[]) {
      const k = keyOf(kind, r);
      if (refused.has(k)) continue;
      const fp = sent.get(k);
      if (fp === undefined) continue;
      if (fp === null) { delete st.synced[k]; continue; }
      st.synced[k] = { fp, stub: stubOf(kind, r) }; // an edit made while the request was in flight differs from fp, so it is sent next round
    }
  }
  for (const c of conflicts) {
    const k = keyOf("documents", { id: c.id });
    st.revs[k] = c.server.rev ?? st.revs[k] ?? 0;
    const mine = current.documents.get(k) as WireDocument | undefined;
    if (!mine) continue;
    const s = c.server;
    if (s.deletedAt !== undefined || (s.title === mine.title && s.content === mine.content)) continue;
    const copyId = `${c.id}-conflict-${hash53(`${s.title}\n${s.content}`)}`;
    const ck = keyOf("documents", { id: copyId });
    if (!current.documents.has(ck)) {
      current.documents.set(ck, { id: copyId, projectId: s.projectId, title: `${s.title} (conflicted copy)`, content: s.content, createdAt: s.createdAt, updatedAt: now });
      conflictedCopies.push({ id: c.id, copyId });
      changedDocuments.push(copyId);
    }
  }
  const merged: WireLibrary = emptyWire();
  for (const kind of SYNC_KINDS) (merged as unknown as Record<string, AnyRec[]>)[kind] = [...current[kind].values()];
  return { library: wireToLocal(merged, local), state: st, conflictedCopies, changedDocuments, received: 0 };
}

export const hasChanges = (plan: PushPlan): boolean => plan.chunks.length > 0;
export { WIRE_KEYS };
