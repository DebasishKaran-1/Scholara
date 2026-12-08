import type { DocumentSource, Project, Source } from "../lib/types";

export const T0 = Date.UTC(2026, 0, 1);

export const cite = (id: string, label = id) =>
  `<span data-citation="${id}" role="button" title="View source ${id}">[${label}]</span>`;

export const src = (id: string, over: Partial<Source> = {}): Source => ({
  id,
  type: "journal-article",
  title: `Title of ${id}`,
  authors: [{ given: "Ada", family: "Lovelace" }],
  year: 2020,
  createdAt: T0,
  updatedAt: T0,
  ...over,
});

export const project = (id: string, docs: Record<string, string>): Project => ({
  id,
  name: id,
  documents: Object.entries(docs).map(([docId, content]) => ({
    id: docId,
    projectId: id,
    title: docId,
    content,
    createdAt: T0,
    updatedAt: T0,
  })),
});

export const att = (documentId: string, sourceId: string, addedAt = T0): DocumentSource => ({ documentId, sourceId, addedAt });
