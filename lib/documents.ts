import type { Project, ProjectDocument } from "./types";

/** Pure, immutable operations on the project tree. No React, no storage. */

export const DEFAULT_TITLE = "Untitled document";
export const MAX_TITLE_LENGTH = 120;
export const BLANK_CONTENT = "<p></p>";

export function generateId(prefix: string, taken: ReadonlySet<string>): string {
  let id: string;
  do {
    id = `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  } while (taken.has(id));
  return id;
}

export const allDocuments = (projects: Project[]): ProjectDocument[] => projects.flatMap((p) => p.documents);

export const allIds = (projects: Project[]): Set<string> =>
  new Set([...projects.map((p) => p.id), ...allDocuments(projects).map((d) => d.id)]);

export function findDocument(projects: Project[], docId: string | null): { project: Project; doc: ProjectDocument } | null {
  if (!docId) return null;
  for (const project of projects) {
    const doc = project.documents.find((d) => d.id === docId);
    if (doc) return { project, doc };
  }
  return null;
}

const cleanTitle = (raw: string) => raw.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_LENGTH);

/** "Untitled document", then "Untitled document 2", "3", … within the project. */
export function defaultTitle(project: Project): string {
  const titles = new Set(project.documents.map((d) => d.title));
  if (!titles.has(DEFAULT_TITLE)) return DEFAULT_TITLE;
  for (let n = 2; ; n++) if (!titles.has(`${DEFAULT_TITLE} ${n}`)) return `${DEFAULT_TITLE} ${n}`;
}

export function createDocument(
  projects: Project[],
  projectId: string,
  rawTitle: string,
  now = Date.now(),
): { projects: Project[]; doc: ProjectDocument } | null {
  const project = projects.find((p) => p.id === projectId);
  if (!project) return null;
  const doc: ProjectDocument = {
    id: generateId("doc", allIds(projects)),
    projectId,
    title: cleanTitle(rawTitle) || defaultTitle(project),
    content: BLANK_CONTENT,
    createdAt: now,
    updatedAt: now,
  };
  return {
    doc,
    projects: projects.map((p) => (p.id === projectId ? { ...p, documents: [...p.documents, doc] } : p)),
  };
}

/** Changes only the title. Returns the same array when nothing changes (empty or identical title). */
export function renameDocument(projects: Project[], docId: string, rawTitle: string, now = Date.now()): Project[] {
  const title = cleanTitle(rawTitle);
  const found = findDocument(projects, docId);
  if (!found || !title || title === found.doc.title) return projects;
  return projects.map((p) =>
    p.id !== found.project.id
      ? p
      : { ...p, documents: p.documents.map((d) => (d.id === docId ? { ...d, title, updatedAt: now } : d)) },
  );
}

/** Removes exactly one document. The project itself is never removed. */
export function deleteDocument(projects: Project[], docId: string): Project[] {
  const found = findDocument(projects, docId);
  if (!found) return projects;
  return projects.map((p) => (p.id === found.project.id ? { ...p, documents: p.documents.filter((d) => d.id !== docId) } : p));
}

/** After deleting `docId`, which document should open? Next sibling, else previous, else none. */
export function nextDocumentAfterDelete(project: Project, docId: string): string | null {
  const i = project.documents.findIndex((d) => d.id === docId);
  if (i === -1) return null;
  return (project.documents[i + 1] ?? project.documents[i - 1])?.id ?? null;
}
