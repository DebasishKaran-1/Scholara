import "server-only";
import { exportConversations } from "../dal/conversations";
import { importLibrary, liveCounts, pull, push, undoImport } from "../dal/library";
import { getAppPool, getAuthPool, withUser } from "../db/scope";
import { checkRequest, fail, json, readJson, requireAccount, guard } from "../http";
import { hit } from "../rate-limit";
import { parseWireLibrary } from "../../sync/validate";

/** Library route logic: sync, import, export. Every handler authenticates first; the user id comes only from the session. */

const MAX_PUSH_BYTES = 30 * 1024 * 1024;
const BATCH_ID = /^[A-Za-z0-9._:-]{1,100}$/;

async function limited(account: string, bucket: string, max: number, windowMs = 60_000): Promise<Response | null> {
  const r = await hit(getAuthPool(), `${bucket}:${account}`, windowMs, max);
  return r.allowed ? null : fail(429, "rate_limited", "Too many requests. Try again shortly.", { "retry-after": String(r.retryAfterSeconds) });
}

async function handlePushImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request, { body: true });
  if (denied) return denied;
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  const slow = await limited(s.account.id, "push", 120);
  if (slow) return slow;
  const body = await readJson(request, MAX_PUSH_BYTES);
  if (body instanceof Response) return body;
  const parsed = parseWireLibrary(body);
  if (!parsed.ok) return fail(400, "bad_request", parsed.error);
  return json(200, await withUser(getAppPool(), s.account.id, (db) => push(db, parsed.value)));
}

async function handlePullImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request);
  if (denied) return denied;
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  const slow = await limited(s.account.id, "pull", 240);
  if (slow) return slow;
  const raw = new URL(request.url).searchParams.get("cursor") ?? "0";
  const cursor = /^\d{1,15}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isFinite(cursor)) return fail(400, "bad_request", "cursor must be a non-negative integer.");
  return json(200, await withUser(getAppPool(), s.account.id, (db) => pull(db, cursor)));
}

async function handleImportImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request, { body: true });
  if (denied) return denied;
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  const slow = await limited(s.account.id, "import", 60);
  if (slow) return slow;
  const body = await readJson(request, MAX_PUSH_BYTES);
  if (body instanceof Response) return body;
  const batchId = (body as Record<string, unknown>)?.batchId;
  if (typeof batchId !== "string" || !BATCH_ID.test(batchId)) return fail(400, "bad_request", "batchId is required (letters, digits, . _ : -, up to 100).");
  const parsed = parseWireLibrary((body as Record<string, unknown>).library);
  if (!parsed.ok) return fail(400, "bad_request", parsed.error);
  const result = await withUser(getAppPool(), s.account.id, async (db) => ({ report: await importLibrary(db, batchId, parsed.value), counts: await liveCounts(db) }));
  return json(200, result);
}

async function handleUndoImportImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request, { body: true });
  if (denied) return denied;
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  const body = await readJson(request, 1024);
  if (body instanceof Response) return body;
  const batchId = (body as Record<string, unknown>)?.batchId;
  if (typeof batchId !== "string" || !BATCH_ID.test(batchId)) return fail(400, "bad_request", "batchId is required.");
  return json(200, { removed: await withUser(getAppPool(), s.account.id, (db) => undoImport(db, batchId)) });
}

async function handleCountsImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request);
  if (denied) return denied;
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  return json(200, { counts: await withUser(getAppPool(), s.account.id, (db) => liveCounts(db)) });
}

/** Everything the account owns, as one JSON file (live records only). PDFs are exported by the file store. */
async function handleExportImpl(request: Request): Promise<Response> {
  const denied = checkRequest(request);
  if (denied) return denied;
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  const { all, conversations } = await withUser(getAppPool(), s.account.id, async (db) => ({ all: await pull(db, 0), conversations: await exportConversations(db) }));
  const live = <T extends { deletedAt?: number }>(l: T[]) => l.filter((x) => x.deletedAt === undefined);
  const out = { exportedAt: Date.now(), format: "scholara-export-1", account: { email: s.account.email }, conversations: { format: "scholara-ai-conversations", schemaVersion: 1, conversations }, library: { ...all, projects: live(all.projects), documents: live(all.documents), sources: live(all.sources), attachments: live(all.attachments), evidence: live(all.evidence), evidenceLinks: live(all.evidenceLinks), pdfFiles: live(all.pdfFiles) } };
  return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json", "content-disposition": 'attachment; filename="scholara-export.json"', "cache-control": "no-store" } });
}

export const handlePush = guard(handlePushImpl);
export const handlePull = guard(handlePullImpl);
export const handleImport = guard(handleImportImpl);
export const handleUndoImport = guard(handleUndoImportImpl);
export const handleCounts = guard(handleCountsImpl);
export const handleExport = guard(handleExportImpl);
