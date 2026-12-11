import type { Conversation, ConversationSummary } from "../conversation";
import type { R, RemoteConversations } from "./persistent-store";

/** Browser calls to the conversation routes. Same-origin, cookie session, JSON. */
async function call<T>(path: string, method = "GET", body?: unknown): Promise<R<T>> {
  try {
    const res = await fetch(path, { method, credentials: "same-origin", headers: body !== undefined ? { "content-type": "application/json" } : undefined, body: body !== undefined ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => null);
    return res.ok ? { ok: true, value: data as T } : { ok: false, status: res.status, message: data?.error?.message ?? "The request failed." };
  } catch {
    return { ok: false, status: 0, message: "The server could not be reached." };
  }
}
const enc = encodeURIComponent;

export const remoteConversations: RemoteConversations = {
  create: (c) => call(`/api/conversations/${enc(c.id)}`, "PUT", { projectId: c.projectId, documentId: c.documentId, title: c.title, createdAt: c.createdAt }),
  append: (id, m) => call(`/api/conversations/${enc(id)}/messages`, "POST", m),
  rename: (id, title) => call(`/api/conversations/${enc(id)}`, "PATCH", { title }),
  remove: (id) => call(`/api/conversations/${enc(id)}`, "DELETE"),
  async list(q) {
    const r = await call<{ conversations: ConversationSummary[] }>(`/api/conversations?projectId=${enc(q.projectId)}${q.documentId ? `&documentId=${enc(q.documentId)}` : ""}`);
    return r.ok ? { ok: true, value: r.value.conversations } : r;
  },
  get: (id) => call<Conversation>(`/api/conversations/${enc(id)}`),
};
