import { reconcileAttachments } from "./attachments";
import { parseEvidence, reconcileEvidenceLinks } from "./evidence";
import { migrateCitations } from "./citations";
import { fromLegacySource, parseSource } from "./sources";
import type { DocumentEvidence, DocumentSource, Evidence, Project, ProjectDocument, Source } from "./types";

const KEY = "scholara:v1";
const CORRUPT_KEY = "scholara:v1:corrupt";
/** Written once, before the first upgrade to version 3, so the pre-migration data can be recovered. */
const BACKUP_KEY = "scholara:backup:pre-v3";
/** Written once, before the first upgrade to version 4 (citations rendered live instead of from a cached label). */
const BACKUP_KEY_V4 = "scholara:backup:pre-v4";
/** Written once, before the first upgrade to version 5 (evidence). The upgrade only adds data; the copy is a safety net. */
const BACKUP_KEY_V5 = "scholara:backup:pre-v5";
const VERSION = 5;

export interface PersistedState {
  version: typeof VERSION;
  projects: Project[];
  /** The global library, soft-deleted records included. */
  sources: Source[];
  /** Document-source relationships. */
  attachments: DocumentSource[];
  /** Global evidence records. Never removed because a source or a document was. */
  evidence: Evidence[];
  /** Document-evidence relationships. */
  evidenceLinks: DocumentEvidence[];
  /** Null when the active project has no documents. */
  activeDocId: string | null;
  activeProjectId: string | null;
  savedAt: number;
}

const isString = (v: unknown): v is string => typeof v === "string";
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** v1 documents had no projectId or timestamps; they are filled in from the owning project. */
function parseDocument(v: unknown, projectId: string, fallbackTime: number): ProjectDocument | null {
  if (!isObject(v) || !isString(v.id) || !isString(v.title) || !isString(v.content)) return null;
  const createdAt = typeof v.createdAt === "number" ? v.createdAt : fallbackTime;
  return {
    id: v.id,
    projectId, // the containing project is authoritative
    title: v.title,
    content: v.content,
    createdAt,
    updatedAt: typeof v.updatedAt === "number" ? v.updatedAt : createdAt,
  };
}

function parseProject(v: unknown, fallbackTime: number, seenDocIds: Set<string>, dropped: { count: number }): Project | null {
  if (!isObject(v) || !isString(v.id) || !isString(v.name) || !Array.isArray(v.documents)) return null;
  const projectId = v.id;
  const documents: ProjectDocument[] = [];
  for (const raw of v.documents) {
    const doc = parseDocument(raw, projectId, fallbackTime);
    if (!doc) {
      dropped.count++;
      continue;
    }
    if (seenDocIds.has(doc.id)) {
      dropped.count++;
      console.warn(`Scholara: dropped a document with duplicate id "${doc.id}".`);
      continue;
    }
    seenDocIds.add(doc.id);
    documents.push(doc);
  }
  // A project with zero documents is valid.
  return { id: projectId, name: v.name, documents };
}

function parseAttachments(v: unknown, dropped: { count: number }): DocumentSource[] {
  if (v === undefined) return []; // versions 1 and 2 had none; they are rebuilt from the citations
  if (!Array.isArray(v)) {
    dropped.count++;
    return [];
  }
  const seen = new Set<string>();
  const out: DocumentSource[] = [];
  for (const raw of v) {
    if (!isObject(raw) || !isString(raw.documentId) || !isString(raw.sourceId)) {
      dropped.count++;
      continue;
    }
    const key = `${raw.documentId}\u0000${raw.sourceId}`;
    if (seen.has(key)) continue; // a repeated pair is harmless; keep one
    seen.add(key);
    out.push({ documentId: raw.documentId, sourceId: raw.sourceId, addedAt: typeof raw.addedAt === "number" ? raw.addedAt : 0 });
  }
  return out;
}

function parseEvidenceList(v: unknown, fallbackTime: number, dropped: { count: number }): Evidence[] {
  if (v === undefined) return []; // versions 1 to 4 had none
  if (!Array.isArray(v)) {
    dropped.count++;
    return [];
  }
  const seen = new Set<string>();
  const out: Evidence[] = [];
  for (const raw of v) {
    const e = parseEvidence(raw, fallbackTime);
    if (!e || seen.has(e.id)) {
      dropped.count++;
      continue;
    }
    seen.add(e.id);
    out.push(e);
  }
  return out;
}

function parseEvidenceLinks(v: unknown, dropped: { count: number }): DocumentEvidence[] {
  if (v === undefined) return [];
  if (!Array.isArray(v)) {
    dropped.count++;
    return [];
  }
  const out: DocumentEvidence[] = [];
  for (const raw of v) {
    if (!isObject(raw) || !isString(raw.documentId) || !isString(raw.evidenceId)) {
      dropped.count++;
      continue;
    }
    out.push({ documentId: raw.documentId, evidenceId: raw.evidenceId, addedAt: typeof raw.addedAt === "number" ? raw.addedAt : 0 });
  }
  return out;
}

/** Reads and validates stored state. Returns null when absent, malformed or unavailable. */
export function loadState(): PersistedState | null {
  if (typeof window === "undefined") return null;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(KEY);
    if (!raw) return null;
    const data: unknown = JSON.parse(raw);
    // Older versions are migrated in memory; loading never rewrites the stored payload. The next save writes version 5.
    if (!isObject(data) || (data.version !== 1 && data.version !== 2 && data.version !== 3 && data.version !== 4 && data.version !== VERSION) || !Array.isArray(data.projects) || !Array.isArray(data.sources)) {
      throw new Error("Unrecognised shape");
    }
    const savedAt = typeof data.savedAt === "number" && data.savedAt > 0 ? data.savedAt : Date.now();
    const seenDocIds = new Set<string>();
    const seenProjectIds = new Set<string>();
    const dropped = { count: 0 };
    const parsedProjects = data.projects
      .map((p) => parseProject(p, savedAt, seenDocIds, dropped))
      .filter((p): p is Project => {
        if (!p || seenProjectIds.has(p.id)) {
          dropped.count++;
          return false;
        }
        seenProjectIds.add(p.id);
        return true;
      });
    if (parsedProjects.length === 0) throw new Error("No valid projects");
    // Versions 1 and 2 stored sources in an older shape. Version 3 sources are already current.
    const legacy = data.version === 1 || data.version === 2;
    const seenSourceIds = new Set<string>();
    const sources: Source[] = [];
    for (const rawSource of data.sources) {
      const parsed = legacy ? fromLegacySource(rawSource, savedAt) : parseSource(rawSource, savedAt);
      if (!parsed || seenSourceIds.has(parsed.id)) {
        dropped.count++;
        continue;
      }
      seenSourceIds.add(parsed.id);
      sources.push(parsed);
    }
    // Citations written before version 4 carry a cached label; drop it wherever the id resolves.
    const projects = data.version === VERSION || data.version === 4 ? parsedProjects : migrateCitations(parsedProjects, sources).projects;
    const attachments = reconcileAttachments(parseAttachments(data.attachments, dropped), projects, sources, savedAt);
    const evidence = parseEvidenceList(data.evidence, savedAt, dropped);
    const evidenceLinks = reconcileEvidenceLinks(parseEvidenceLinks(data.evidenceLinks, dropped), projects, evidence);
    if (data.version !== VERSION) {
      // Keep the oldest pre-migration copy of each upgrade; never overwrite it.
      const key = legacy ? BACKUP_KEY : data.version === 4 ? BACKUP_KEY_V5 : BACKUP_KEY_V4;
      try {
        if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, raw);
      } catch { /* storage full or blocked */ }
    }

    if (dropped.count > 0) {
      // Something unreadable was discarded; keep the original so it can be recovered by hand.
      try {
        window.localStorage.setItem(CORRUPT_KEY, raw);
      } catch { /* storage full or blocked */ }
      console.warn(`Scholara: ${dropped.count} unreadable item(s) were dropped from stored data. The original is kept under "${CORRUPT_KEY}".`);
    }
    const owner = isString(data.activeDocId)
      ? projects.find((p) => p.documents.some((d) => d.id === data.activeDocId))
      : undefined;
    const activeProject = owner ?? projects.find((p) => p.id === data.activeProjectId) ?? projects.find((p) => p.documents.length > 0) ?? projects[0];
    const activeDocId = owner ? (data.activeDocId as string) : (activeProject.documents[0]?.id ?? null);
    return { version: VERSION, projects, sources, attachments, evidence, evidenceLinks, activeDocId, activeProjectId: activeProject.id, savedAt };
  } catch (err) {
    // Keep the unreadable blob so it is not silently lost when the next save overwrites it.
    try {
      if (raw) window.localStorage.setItem(CORRUPT_KEY, raw);
    } catch { /* storage full or blocked */ }
    console.warn("Scholara: stored data was unreadable and has been ignored.", err);
    return null;
  }
}

/** Returns true when the write succeeded. */
export function saveState(state: Omit<PersistedState, "version" | "savedAt" | "evidence" | "evidenceLinks"> & Partial<Pick<PersistedState, "evidence" | "evidenceLinks">>): boolean {
  try {
    const payload: PersistedState = { version: VERSION, savedAt: Date.now(), evidence: [], evidenceLinks: [], ...state };
    window.localStorage.setItem(KEY, JSON.stringify(payload));
    return true;
  } catch (err) {
    console.warn("Scholara: could not save to local storage.", err);
    return false;
  }
}
