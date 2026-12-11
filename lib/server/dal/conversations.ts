import "server-only";
import { DEFAULT_LIMITS, SCHEMA_VERSION, type Conversation, type ConversationSummary, type StoredMessage } from "../../ai/conversation";
import type { UserDb } from "../db/scope";

/**
 * AI conversations (M6-F). A conversation belongs to one user, one project and (optionally) one document. Messages are stored as the
 * client's own StoredMessage JSON, unchanged, so the citation and evidence snapshots they carry (what was sent, which passage a
 * citation pointed at, statement checks, synthesis sections) are restored exactly as they were. Callers validate with
 * `validMessage` before anything is written; this file enforces the sizes.
 */

export const LIMITS = { conversations: 2000, messagesPerConversation: DEFAULT_LIMITS.maxMessagesPerConversation, messageBytes: DEFAULT_LIMITS.maxMessageBytes, totalBytes: DEFAULT_LIMITS.maxTotalBytes };
export type AppendResult = "added" | "exists" | "no_conversation" | "too_many" | "too_large" | "full";

type Row = Record<string, unknown>;
const summary = (r: Row): ConversationSummary => ({
  id: String(r.id), schemaVersion: Number(r.schema_version), projectId: String(r.project_id), ...(r.document_id ? { documentId: String(r.document_id) } : {}),
  title: String(r.title), createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), messageCount: Number(r.message_count ?? 0),
});

export async function listConversations(db: UserDb, q: { projectId: string; documentId?: string }): Promise<ConversationSummary[]> {
  const rows = await db.query(
    `select c.*, (select count(*) from messages m where m.user_id = c.user_id and m.conversation_id = c.id) as message_count
       from conversations c where c.project_id = $1 and ($2::text is null or c.document_id = $2) and c.deleted_at is null order by c.updated_at desc, c.id limit 200`,
    [q.projectId, q.documentId ?? null]);
  return rows.map(summary);
}

export async function getConversation(db: UserDb, id: string): Promise<Conversation | undefined> {
  const c = (await db.query(`select * from conversations where id = $1 and deleted_at is null`, [id]))[0];
  if (!c) return undefined;
  const msgs = await db.query(`select body from messages where conversation_id = $1 order by seq`, [id]);
  const { messageCount: _n, ...head } = summary(c);
  void _n;
  return { ...head, messages: msgs.map((m) => m.body as StoredMessage) };
}

/** Creates the conversation if it is new. An existing one is left as it is (the call can be repeated safely). */
export async function createConversation(db: UserDb, c: { id: string; projectId: string; documentId?: string; title: string; createdAt: number }): Promise<"created" | "exists" | "full"> {
  const n = Number((await db.query<{ n: string }>(`select count(*) as n from conversations where deleted_at is null`))[0].n);
  const exists = (await db.query(`select 1 from conversations where id = $1`, [c.id])).length > 0;
  if (exists) return "exists";
  if (n >= LIMITS.conversations) return "full";
  await db.query(`insert into conversations (user_id, id, project_id, document_id, title, schema_version, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$7)`,
    [db.userId, c.id, c.projectId, c.documentId ?? "", c.title, SCHEMA_VERSION, c.createdAt]);
  return "created";
}

export async function appendMessage(db: UserDb, conversationId: string, m: StoredMessage): Promise<AppendResult> {
  const conv = (await db.query(`select id from conversations where id = $1 and deleted_at is null for update`, [conversationId]))[0];
  if (!conv) return "no_conversation";
  const body = JSON.stringify(m);
  if (Buffer.byteLength(body) > LIMITS.messageBytes) return "too_large";
  if ((await db.query(`select 1 from messages where conversation_id = $1 and id = $2`, [conversationId, m.id])).length) return "exists";
  const count = Number((await db.query<{ n: string }>(`select count(*) as n from messages where conversation_id = $1`, [conversationId]))[0].n);
  if (count >= LIMITS.messagesPerConversation) return "too_many";
  const total = Number((await db.query<{ n: string | null }>(`select coalesce(sum(octet_length(body::text)),0) as n from messages`))[0].n);
  if (total + Buffer.byteLength(body) > LIMITS.totalBytes) return "full";
  await db.query(`insert into messages (user_id, conversation_id, id, role, created_at, body) values ($1,$2,$3,$4,$5,$6::jsonb)`, [db.userId, conversationId, m.id, m.role, m.createdAt, body]);
  await db.query(`update conversations set updated_at = greatest(updated_at, $2) where id = $1`, [conversationId, m.createdAt]);
  return "added";
}

export async function renameConversation(db: UserDb, id: string, title: string, now: number): Promise<boolean> {
  return (await db.query(`update conversations set title = $2, updated_at = greatest(updated_at, $3) where id = $1 and deleted_at is null returning id`, [id, title, now])).length > 0;
}
/** Removes the conversation and its messages for good (messages cascade). Only the user's own explicit action calls this. */
export async function deleteConversation(db: UserDb, id: string): Promise<boolean> {
  return (await db.query(`delete from conversations where id = $1 returning id`, [id])).length > 0;
}
export async function exportConversations(db: UserDb): Promise<Conversation[]> {
  const ids = await db.query(`select id from conversations where deleted_at is null order by created_at`);
  const out: Conversation[] = [];
  for (const r of ids) { const c = await getConversation(db, String(r.id)); if (c) out.push(c); }
  return out;
}
