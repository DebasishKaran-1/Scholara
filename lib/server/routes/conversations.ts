import "server-only";
import { MAX_TITLE_CHARS, validMessage } from "../../ai/conversation";
import { appendMessage, createConversation, deleteConversation, getConversation, listConversations, renameConversation } from "../dal/conversations";
import { getAppPool, getAuthPool, withUser } from "../db/scope";
import { checkRequest, fail, json, readJson, requireAccount, guard } from "../http";
import { isFileId } from "../objects/store";
import { hit } from "../rate-limit";

/** Conversation routes (M6-F). Owner only. Ids are validated; message bodies are checked with the same validators the app uses. */

const idOk = (v: unknown): v is string => typeof v === "string" && isFileId(v);
const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

async function gate(request: Request, body: boolean, bucket: string, max: number) {
  const denied = checkRequest(request, { body });
  if (denied) return denied;
  const s = await requireAccount(request);
  if (s instanceof Response) return s;
  const r = await hit(getAuthPool(), `${bucket}:${s.account.id}`, 60_000, max);
  if (!r.allowed) return fail(429, "rate_limited", "Too many requests. Try again shortly.", { "retry-after": String(r.retryAfterSeconds) });
  return s;
}

async function handleListConversationsImpl(request: Request): Promise<Response> {
  const s = await gate(request, false, "convlist", 240);
  if (s instanceof Response) return s;
  const u = new URL(request.url);
  const projectId = u.searchParams.get("projectId");
  const documentId = u.searchParams.get("documentId") ?? undefined;
  if (!idOk(projectId) || (documentId !== undefined && !idOk(documentId))) return fail(400, "bad_request", "projectId is required.");
  return json(200, { conversations: await withUser(getAppPool(), s.account.id, (db) => listConversations(db, { projectId, documentId })) });
}

async function handleGetConversationImpl(request: Request, id: string): Promise<Response> {
  const s = await gate(request, false, "convget", 240);
  if (s instanceof Response) return s;
  if (!idOk(id)) return fail(400, "bad_request", "Invalid id.");
  const c = await withUser(getAppPool(), s.account.id, (db) => getConversation(db, id));
  return c ? json(200, c) : fail(404, "not_found", "That conversation is not in your account.");
}

/** PUT creates the conversation (repeatable). Body: { projectId, documentId?, title, createdAt }. */
async function handleCreateConversationImpl(request: Request, id: string): Promise<Response> {
  const s = await gate(request, true, "convwrite", 240);
  if (s instanceof Response) return s;
  if (!idOk(id)) return fail(400, "bad_request", "Invalid id.");
  const b = await readJson(request, 4096);
  if (b instanceof Response) return b;
  const o = b as Record<string, unknown>;
  if (!idOk(o?.projectId) || (o.documentId !== undefined && !idOk(o.documentId)) || typeof o.title !== "string" || typeof o.createdAt !== "number") return fail(400, "bad_request", "Invalid conversation.");
  const title = o.title.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS) || "Conversation";
  const r = await withUser(getAppPool(), s.account.id, (db) => createConversation(db, { id, projectId: o.projectId as string, documentId: o.documentId as string | undefined, title, createdAt: o.createdAt as number }));
  return r === "full" ? fail(413, "limit", "You have reached the conversation limit.") : json(r === "created" ? 201 : 200, { ok: true });
}

async function handleAppendMessageImpl(request: Request, id: string): Promise<Response> {
  const s = await gate(request, true, "convwrite", 240);
  if (s instanceof Response) return s;
  if (!idOk(id)) return fail(400, "bad_request", "Invalid id.");
  const b = await readJson(request, 96 * 1024);
  if (b instanceof Response) return b;
  if (!validMessage(b)) return fail(400, "bad_request", "That is not a valid stored message.");
  const r = await withUser(getAppPool(), s.account.id, (db) => appendMessage(db, id, b));
  if (r === "no_conversation") return fail(404, "not_found", "That conversation is not in your account.");
  if (r === "too_large" || r === "too_many" || r === "full") return fail(413, "limit", r === "too_large" ? "That message is too large to store." : r === "too_many" ? "This conversation has reached its message limit." : "Your conversation storage is full.");
  return json(r === "added" ? 201 : 200, { ok: true });
}

async function handleRenameConversationImpl(request: Request, id: string): Promise<Response> {
  const s = await gate(request, true, "convwrite", 240);
  if (s instanceof Response) return s;
  if (!idOk(id)) return fail(400, "bad_request", "Invalid id.");
  const b = await readJson(request, 2048);
  if (b instanceof Response) return b;
  const title = (b as Record<string, unknown>)?.title;
  if (!str(title, 2000)) return fail(400, "bad_request", "A title is required.");
  const ok = await withUser(getAppPool(), s.account.id, (db) => renameConversation(db, id, title.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE_CHARS), Date.now()));
  return ok ? json(200, { ok: true }) : fail(404, "not_found", "That conversation is not in your account.");
}

async function handleDeleteConversationImpl(request: Request, id: string): Promise<Response> {
  const s = await gate(request, false, "convwrite", 240);
  if (s instanceof Response) return s;
  if (!idOk(id)) return fail(400, "bad_request", "Invalid id.");
  const ok = await withUser(getAppPool(), s.account.id, (db) => deleteConversation(db, id));
  return ok ? json(200, { ok: true }) : fail(404, "not_found", "That conversation is not in your account.");
}

export const handleListConversations = guard(handleListConversationsImpl);
export const handleGetConversation = guard(handleGetConversationImpl);
export const handleCreateConversation = guard(handleCreateConversationImpl);
export const handleAppendMessage = guard(handleAppendMessageImpl);
export const handleRenameConversation = guard(handleRenameConversationImpl);
export const handleDeleteConversation = guard(handleDeleteConversationImpl);
