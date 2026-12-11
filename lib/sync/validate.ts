import { emptyWire, type WireLibrary } from "./wire";

/**
 * Hand-written validation of records arriving at the server (roadmap 3.5: no schema library). Strict about types and sizes; it
 * rejects the whole request on the first problem so a half-valid batch is never applied. It does not check ownership: the
 * database's row-level security does, and ids in the body are only ever keys inside the caller's own rows.
 */

export const LIMITS = { perKind: 5000, id: 128, text: 5000, abstract: 20000, notes: 50000, excerpt: 50000, content: 2_000_000, title: 1000, tags: 64 };

type R = { ok: true; value: WireLibrary } | { ok: false; error: string };
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const SOURCE_TYPES = new Set(["journal-article", "conference-paper", "book", "book-chapter", "thesis", "report", "website", "preprint", "other"]);
const EVIDENCE_TYPES = new Set(["quotation", "paraphrase", "finding", "statistic", "note"]);
const ORIGINS = new Set(["manual", "pdf"]);

class Bad extends Error {}
const need = (c: unknown, msg: string): void => {
  if (!c) throw new Bad(msg);
};
const str = (o: Record<string, unknown>, k: string, max: number, what: string): string => {
  const v = o[k];
  need(typeof v === "string" && v.length <= max, `${what}.${k} must be a string of at most ${max} characters`);
  return v as string;
};
const id = (o: Record<string, unknown>, k: string, what: string): string => {
  const v = str(o, k, LIMITS.id, what);
  need(v.length > 0, `${what}.${k} must not be empty`);
  return v;
};
const optStr = (o: Record<string, unknown>, k: string, max: number, what: string): string | undefined => (o[k] === undefined || o[k] === null ? undefined : str(o, k, max, what));
const num = (o: Record<string, unknown>, k: string, what: string): number => {
  const v = o[k];
  need(typeof v === "number" && Number.isFinite(v) && v >= 0, `${what}.${k} must be a non-negative number`);
  return v as number;
};
const optNum = (o: Record<string, unknown>, k: string, what: string): number | undefined => (o[k] === undefined || o[k] === null ? undefined : num(o, k, what));
const list = (v: unknown, what: string): Record<string, unknown>[] => {
  if (v === undefined) return [];
  need(Array.isArray(v) && v.length <= LIMITS.perKind, `${what} must be an array of at most ${LIMITS.perKind} records`);
  return (v as unknown[]).map((x) => {
    need(isObj(x), `${what} must contain objects`);
    return x as Record<string, unknown>;
  });
};

export function parseWireLibrary(input: unknown): R {
  try {
    need(isObj(input), "The body must be an object.");
    const b = input as Record<string, unknown>;
    const out = emptyWire();
    for (const p of list(b.projects, "projects"))
      out.projects.push({ id: id(p, "id", "project"), name: str(p, "name", LIMITS.title, "project"), createdAt: num(p, "createdAt", "project"), updatedAt: num(p, "updatedAt", "project"), ...(optNum(p, "deletedAt", "project") !== undefined ? { deletedAt: optNum(p, "deletedAt", "project") } : {}) });
    for (const d of list(b.documents, "documents"))
      out.documents.push({
        id: id(d, "id", "document"),
        projectId: id(d, "projectId", "document"),
        title: str(d, "title", LIMITS.title, "document"),
        content: str(d, "content", LIMITS.content, "document"),
        createdAt: num(d, "createdAt", "document"),
        updatedAt: num(d, "updatedAt", "document"),
        ...(optNum(d, "deletedAt", "document") !== undefined ? { deletedAt: optNum(d, "deletedAt", "document") } : {}),
        ...(optNum(d, "baseRev", "document") !== undefined ? { baseRev: optNum(d, "baseRev", "document") } : {}),
      });
    for (const s of list(b.sources, "sources")) {
      need(typeof s.type === "string" && SOURCE_TYPES.has(s.type), "source.type is not a known type");
      need(Array.isArray(s.authors) && s.authors.length <= 200 && s.authors.every((a) => isObj(a) && typeof a.family === "string" && a.family.length <= 300 && (a.given === undefined || (typeof a.given === "string" && a.given.length <= 300))), "source.authors is invalid");
      const y = optNum(s, "year", "source");
      out.sources.push({
        id: id(s, "id", "source"),
        type: s.type as never,
        title: str(s, "title", LIMITS.text, "source"),
        authors: s.authors as never,
        ...(optStr(s, "containerTitle", LIMITS.text, "source") !== undefined ? { containerTitle: optStr(s, "containerTitle", LIMITS.text, "source") } : {}),
        ...(y !== undefined ? { year: y } : {}),
        ...(optStr(s, "doi", 300, "source") !== undefined ? { doi: optStr(s, "doi", 300, "source") } : {}),
        ...(optStr(s, "url", 2000, "source") !== undefined ? { url: optStr(s, "url", 2000, "source") } : {}),
        ...(optStr(s, "abstract", LIMITS.abstract, "source") !== undefined ? { abstract: optStr(s, "abstract", LIMITS.abstract, "source") } : {}),
        ...(optStr(s, "volume", 100, "source") !== undefined ? { volume: optStr(s, "volume", 100, "source") } : {}),
        ...(optStr(s, "issue", 100, "source") !== undefined ? { issue: optStr(s, "issue", 100, "source") } : {}),
        ...(optStr(s, "pages", 100, "source") !== undefined ? { pages: optStr(s, "pages", 100, "source") } : {}),
        ...(optNum(s, "pageCount", "source") !== undefined ? { pageCount: optNum(s, "pageCount", "source") } : {}),
        ...(optStr(s, "publisher", LIMITS.text, "source") !== undefined ? { publisher: optStr(s, "publisher", LIMITS.text, "source") } : {}),
        createdAt: num(s, "createdAt", "source"),
        updatedAt: num(s, "updatedAt", "source"),
        ...(optNum(s, "deletedAt", "source") !== undefined ? { deletedAt: optNum(s, "deletedAt", "source") } : {}),
      });
    }
    for (const a of list(b.attachments, "attachments"))
      out.attachments.push({ documentId: id(a, "documentId", "attachment"), sourceId: id(a, "sourceId", "attachment"), addedAt: num(a, "addedAt", "attachment"), ...(optNum(a, "deletedAt", "attachment") !== undefined ? { deletedAt: optNum(a, "deletedAt", "attachment") } : {}) });
    for (const e of list(b.evidence, "evidence")) {
      need(typeof e.type === "string" && EVIDENCE_TYPES.has(e.type), "evidence.type is not a known type");
      need(typeof e.origin === "string" && ORIGINS.has(e.origin), "evidence.origin is not a known origin");
      need(Array.isArray(e.tags) && e.tags.length <= LIMITS.tags && e.tags.every((t) => typeof t === "string" && t.length <= 100), "evidence.tags is invalid");
      let pdf: { fileId: string; page: number } | undefined;
      if (e.pdf !== undefined && e.pdf !== null) {
        need(isObj(e.pdf), "evidence.pdf is invalid");
        const r = e.pdf as Record<string, unknown>;
        pdf = { fileId: id(r, "fileId", "evidence.pdf"), page: num(r, "page", "evidence.pdf") };
      }
      out.evidence.push({
        id: id(e, "id", "evidence"),
        sourceId: id(e, "sourceId", "evidence"),
        type: e.type as never,
        excerpt: str(e, "excerpt", LIMITS.excerpt, "evidence"),
        notes: str(e, "notes", LIMITS.notes, "evidence"),
        ...(optStr(e, "pages", 100, "evidence") !== undefined ? { pages: optStr(e, "pages", 100, "evidence") } : {}),
        ...(optStr(e, "section", LIMITS.text, "evidence") !== undefined ? { section: optStr(e, "section", LIMITS.text, "evidence") } : {}),
        ...(optStr(e, "location", 2000, "evidence") !== undefined ? { location: optStr(e, "location", 2000, "evidence") } : {}),
        ...(pdf ? { pdf } : {}),
        tags: e.tags as string[],
        origin: e.origin as never,
        createdAt: num(e, "createdAt", "evidence"),
        updatedAt: num(e, "updatedAt", "evidence"),
        ...(optNum(e, "deletedAt", "evidence") !== undefined ? { deletedAt: optNum(e, "deletedAt", "evidence") } : {}),
      });
    }
    for (const l of list(b.evidenceLinks, "evidenceLinks"))
      out.evidenceLinks.push({ documentId: id(l, "documentId", "evidenceLink"), evidenceId: id(l, "evidenceId", "evidenceLink"), addedAt: num(l, "addedAt", "evidenceLink"), ...(optNum(l, "deletedAt", "evidenceLink") !== undefined ? { deletedAt: optNum(l, "deletedAt", "evidenceLink") } : {}) });
    for (const f of list(b.pdfFiles, "pdfFiles")) {
      need(isObj(f.extraction) && typeof (f.extraction as Record<string, unknown>).status === "string", "pdfFile.extraction is invalid");
      const hash = str(f, "hash", 128, "pdfFile");
      need(/^[0-9a-f]{64}$/.test(hash), "pdfFile.hash must be a SHA-256 in hex");
      out.pdfFiles.push({
        id: id(f, "id", "pdfFile"),
        sourceId: id(f, "sourceId", "pdfFile"),
        filename: str(f, "filename", 500, "pdfFile"),
        size: num(f, "size", "pdfFile"),
        hash,
        pageCount: num(f, "pageCount", "pdfFile"),
        importedAt: num(f, "importedAt", "pdfFile"),
        extraction: f.extraction as never,
        ...(optNum(f, "updatedAt", "pdfFile") !== undefined ? { updatedAt: optNum(f, "updatedAt", "pdfFile") } : {}),
        ...(optNum(f, "deletedAt", "pdfFile") !== undefined ? { deletedAt: optNum(f, "deletedAt", "pdfFile") } : {}),
      });
    }
    return { ok: true, value: out };
  } catch (e) {
    if (e instanceof Bad) return { ok: false, error: e.message };
    throw e;
  }
}
