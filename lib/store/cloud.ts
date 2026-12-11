import type { PersistedState } from "../storage";
import type { DocumentEvidence, DocumentSource, Evidence, Project, ProjectDocument, Source } from "../types";
import { emptyWire, type WireLibrary } from "../sync/wire";

/**
 * Mapping between the local library and the wire records (M6-G, M6-D client side). Pure: no network, no storage.
 * Ids are never changed, so citations inside document HTML, evidence links and source ids keep working after a round trip.
 */

export type LocalLibrary = Pick<PersistedState, "projects" | "sources" | "attachments" | "evidence" | "evidenceLinks">;

/** What goes to the server. Projects have no timestamps locally, so they take their oldest document's. PDF files stay on this device. */
export function localToWire(l: LocalLibrary): WireLibrary {
  const w = emptyWire();
  const now = Date.now();
  for (const p of l.projects) {
    const created = p.documents.length ? Math.min(...p.documents.map((d) => d.createdAt)) : now;
    const updated = p.documents.length ? Math.max(...p.documents.map((d) => d.updatedAt)) : now;
    w.projects.push({ id: p.id, name: p.name, createdAt: created, updatedAt: updated });
    for (const d of p.documents) w.documents.push({ id: d.id, projectId: p.id, title: d.title, content: d.content, createdAt: d.createdAt, updatedAt: d.updatedAt });
  }
  w.sources = l.sources.map((s) => ({ ...s }));
  w.attachments = l.attachments.map((a) => ({ ...a }));
  w.evidence = l.evidence.map((e) => ({ ...e }));
  w.evidenceLinks = l.evidenceLinks.map((x) => ({ ...x }));
  return w;
}

/** A short content hash for verification reports (FNV-1a over UTF-16 code units; not cryptographic). */
export function contentHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}

export interface LibraryCounts {
  projects: number;
  documents: number;
  sources: number;
  evidence: number;
}
export const localCounts = (l: LocalLibrary): LibraryCounts => ({
  projects: l.projects.length,
  documents: l.projects.reduce((n, p) => n + p.documents.length, 0),
  sources: l.sources.filter((s) => s.deletedAt === undefined).length,
  evidence: l.evidence.length,
});

export interface MergeResult {
  library: LocalLibrary;
  added: { documents: number; sources: number; evidence: number; projects: number };
  conflictedCopies: { id: string; copyId: string }[];
}

const stripWire = <T extends object>(x: T): T => {
  const { rev: _rev, baseRev: _b, ...rest } = x as Record<string, unknown>;
  void _rev; void _b;
  return rest as T;
};

/**
 * Brings cloud records into the local library without losing anything local. Additive: records that only exist on one side are
 * kept; a record on both sides takes the newer `updatedAt`; documents that differ on both sides keep both (the older one becomes
 * a "conflicted copy"). A cloud tombstone removes a local record only if the local one has not been edited since it. Deletions
 * made locally are not known to the cloud copy and are not propagated by this one-off merge.
 */
export function mergeCloudIntoLocal(local: LocalLibrary, cloud: WireLibrary): MergeResult {
  const added = { documents: 0, sources: 0, evidence: 0, projects: 0 };
  const conflictedCopies: MergeResult["conflictedCopies"] = [];

  const projects: Project[] = local.projects.map((p) => ({ ...p, documents: [...p.documents] }));
  const byProject = new Map(projects.map((p) => [p.id, p]));
  for (const cp of cloud.projects) {
    if (cp.deletedAt !== undefined) continue;
    const mine = byProject.get(cp.id);
    if (!mine) {
      const p: Project = { id: cp.id, name: cp.name, documents: [] };
      projects.push(p);
      byProject.set(p.id, p);
      added.projects++;
    } else if (cp.updatedAt > Math.max(0, ...mine.documents.map((d) => d.updatedAt)) && mine.name !== cp.name) mine.name = cp.name;
  }
  const docById = new Map(projects.flatMap((p) => p.documents.map((d) => [d.id, { d, p }] as const)));
  for (const cd of cloud.documents) {
    const mine = docById.get(cd.id);
    if (cd.deletedAt !== undefined) {
      if (mine && mine.d.updatedAt <= cd.deletedAt) mine.p.documents = mine.p.documents.filter((d) => d.id !== cd.id);
      continue;
    }
    const target = byProject.get(cd.projectId) ?? projects[0];
    const incoming: ProjectDocument = { id: cd.id, projectId: target.id, title: cd.title, content: cd.content, createdAt: cd.createdAt, updatedAt: cd.updatedAt };
    if (!mine) {
      target.documents.push(incoming);
      added.documents++;
      continue;
    }
    if (mine.d.content === incoming.content && mine.d.title === incoming.title) continue;
    const cloudNewer = incoming.updatedAt > mine.d.updatedAt;
    const older = cloudNewer ? mine.d : incoming;
    const copyId = `${cd.id}-conflict-${contentHash(older.content + older.title)}`;
    if (!docById.has(copyId)) {
      mine.p.documents.push({ ...older, id: copyId, projectId: mine.p.id, title: `${older.title} (conflicted copy)` });
      docById.set(copyId, { d: mine.p.documents.at(-1)!, p: mine.p });
      conflictedCopies.push({ id: cd.id, copyId });
      added.documents++;
    }
    if (cloudNewer) {
      mine.d.title = incoming.title;
      mine.d.content = incoming.content;
      mine.d.updatedAt = incoming.updatedAt;
    }
  }

  const sources: Source[] = local.sources.map((s) => ({ ...s }));
  const sById = new Map(sources.map((s) => [s.id, s]));
  for (const cs of cloud.sources) {
    const incoming = stripWire(cs);
    const mine = sById.get(cs.id);
    if (!mine) {
      sources.push(incoming);
      sById.set(cs.id, incoming);
      added.sources++;
    } else if (incoming.updatedAt > mine.updatedAt) Object.assign(mine, incoming, { deletedAt: incoming.deletedAt });
  }

  let evidence: Evidence[] = local.evidence.map((e) => ({ ...e }));
  const eById = new Map(evidence.map((e) => [e.id, e]));
  for (const ce of cloud.evidence) {
    const mine = eById.get(ce.id);
    const { deletedAt, ...rest } = stripWire(ce);
    if (deletedAt !== undefined) {
      if (mine && mine.updatedAt <= deletedAt) evidence = evidence.filter((e) => e.id !== ce.id);
      continue;
    }
    if (!mine) {
      evidence.push(rest as Evidence);
      added.evidence++;
    } else if (rest.updatedAt > mine.updatedAt) Object.assign(mine, rest);
  }

  const keep = <T extends { documentId: string; addedAt: number; deletedAt?: number }>(mine: T[], theirs: T[], key: (x: T) => string): T[] => {
    const m = new Map(mine.map((x) => [key(x), x]));
    for (const t of theirs) {
      const { deletedAt, ...rest } = stripWire(t);
      const cur = m.get(key(t));
      if (deletedAt !== undefined) {
        if (cur && cur.addedAt <= deletedAt) m.delete(key(t));
      } else if (!cur) m.set(key(t), rest as unknown as T);
    }
    return [...m.values()];
  };
  const attachments = keep<DocumentSource>(local.attachments, cloud.attachments, (a) => `${a.documentId}|${a.sourceId}`);
  const evidenceLinks = keep<DocumentEvidence>(local.evidenceLinks, cloud.evidenceLinks, (a) => `${a.documentId}|${a.evidenceId}`);
  return { library: { projects, sources, attachments, evidence, evidenceLinks }, added, conflictedCopies };
}
