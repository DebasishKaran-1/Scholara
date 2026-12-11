import type { Conversation, ConversationStore, ConversationSummary, NewConversation, StoredMessage } from "../conversation";

/**
 * Conversations kept in the user's account (M6-F), on top of the in-memory store the chat already uses.
 *
 * The in-memory store stays the source of truth while the page is open, so chatting never waits for the network and still works
 * offline. When saving to the account is switched on, every write is also queued for the server, in order, and retried with a
 * growing delay until it is accepted. Nothing is queued while the switch is off. The queue lives in memory only: conversation text
 * is not written to the browser's storage.
 */

export type R<T = unknown> = { ok: true; value: T } | { ok: false; status: number; message: string };
export interface RemoteConversations {
  create(c: { id: string; projectId: string; documentId?: string; title: string; createdAt: number }): Promise<R>;
  append(id: string, m: StoredMessage): Promise<R>;
  rename(id: string, title: string): Promise<R>;
  remove(id: string): Promise<R>;
  list(q: { projectId: string; documentId?: string }): Promise<R<ConversationSummary[]>>;
  get(id: string): Promise<R<Conversation>>;
}

export interface PersistState {
  /** Writes waiting to reach the account. */
  pending: number;
  /** Writes the server refused (too large, over a limit). They are not retried. */
  rejected: number;
  /** "unauthorized": the session ended; nothing is sent until the user signs in again. */
  paused: null | "unauthorized";
  lastError: string;
}

type Op =
  | { k: "create"; conv: { id: string; projectId: string; documentId?: string; title: string; createdAt: number } }
  | { k: "append"; id: string; message: StoredMessage }
  | { k: "rename"; id: string; title: string }
  | { k: "remove"; id: string };

export interface PersistentStore extends ConversationStore {
  /** The most recent saved conversation of a document, loaded into memory. Undefined when none (or saving is off / unreachable). */
  restoreLatest(projectId: string, documentId: string): Promise<Conversation | undefined>;
  history(projectId: string, documentId: string): Promise<ConversationSummary[]>;
  /** Loads one saved conversation into memory and returns it. */
  open(id: string): Promise<Conversation | undefined>;
  /** Queues everything now in memory (used when saving is switched on). */
  uploadExisting(): Promise<void>;
  flush(): Promise<void>;
  /** Forgets queued writes (saving was switched off or the account changed). */
  clearQueue(): void;
  state(): PersistState;
}

export interface PersistOptions {
  memory: ConversationStore;
  remote: RemoteConversations;
  enabled: () => boolean;
  onState?: (s: PersistState) => void;
  /** Delay before the next try after a failure; the default doubles up to five minutes. */
  schedule?: (fn: () => void, attempt: number) => void;
}

const defaultSchedule = (fn: () => void, attempt: number) => { setTimeout(fn, Math.min(300_000, 3_000 * 2 ** Math.min(attempt, 7))); };

export function createPersistentStore(o: PersistOptions): PersistentStore {
  const queue: Op[] = [];
  let rejected = 0, lastError = "", paused: PersistState["paused"] = null, running = false, attempt = 0;
  const schedule = o.schedule ?? defaultSchedule;
  const snapshot = (): PersistState => ({ pending: queue.length, rejected, paused, lastError });
  const notify = () => o.onState?.(snapshot());

  const send = (op: Op): Promise<R> => {
    switch (op.k) {
      case "create": return o.remote.create(op.conv);
      case "append": return o.remote.append(op.id, op.message);
      case "rename": return o.remote.rename(op.id, op.title);
      case "remove": return o.remote.remove(op.id);
    }
  };

  async function flush(): Promise<void> {
    if (running || paused) return;
    running = true;
    try {
      while (queue.length && o.enabled()) {
        const r = await send(queue[0]);
        if (r.ok) { queue.shift(); attempt = 0; lastError = ""; notify(); continue; }
        if (r.status === 401) { paused = "unauthorized"; lastError = "Your session ended, so conversations are not being saved. Sign in again."; notify(); return; }
        if (r.status === 0 || r.status >= 500 || r.status === 429) {
          lastError = r.status === 0 ? "You appear to be offline. Conversations will be saved when you are back." : r.message;
          notify();
          schedule(() => void flush(), attempt++);
          return;
        }
        // 4xx other than the above: the server will never accept this write. Drop it and say so; keep going.
        queue.shift();
        rejected++;
        lastError = r.message;
        notify();
      }
      if (!o.enabled()) { queue.length = 0; notify(); }
    } finally {
      running = false;
    }
  }
  const enqueue = (op: Op) => {
    if (!o.enabled()) return;
    queue.push(op);
    notify();
    void flush();
  };

  const hydrate = async (c: Conversation): Promise<Conversation | undefined> => {
    if (!(await o.memory.getConversation(c.id))) await o.memory.importAll({ format: "scholara-ai-conversations", schemaVersion: c.schemaVersion, exportedAt: Date.now(), conversations: [c] });
    return o.memory.getConversation(c.id);
  };

  return {
    ...o.memory,
    listConversations: (q) => o.memory.listConversations(q),
    getConversation: (id) => o.memory.getConversation(id),
    async createConversation(meta: NewConversation) {
      const c = await o.memory.createConversation(meta);
      enqueue({ k: "create", conv: { id: c.id, projectId: c.projectId, ...(c.documentId ? { documentId: c.documentId } : {}), title: c.title, createdAt: c.createdAt } });
      return c;
    },
    async appendMessage(id, message) {
      await o.memory.appendMessage(id, message);
      enqueue({ k: "append", id, message });
    },
    async renameConversation(id, title) {
      await o.memory.renameConversation(id, title);
      enqueue({ k: "rename", id, title });
    },
    async deleteConversation(id) {
      await o.memory.deleteConversation(id);
      for (let i = queue.length - 1; i >= 0; i--) if ((queue[i] as { id?: string; conv?: { id: string } }).id === id || (queue[i] as { conv?: { id: string } }).conv?.id === id) queue.splice(i, 1);
      enqueue({ k: "remove", id });
    },
    async restoreLatest(projectId, documentId) {
      if (!o.enabled()) return undefined;
      const list = await o.remote.list({ projectId, documentId });
      if (!list.ok || !list.value.length) return undefined;
      const got = await o.remote.get(list.value[0].id);
      return got.ok ? hydrate(got.value) : undefined;
    },
    async history(projectId, documentId) {
      if (!o.enabled()) return [];
      const r = await o.remote.list({ projectId, documentId });
      return r.ok ? r.value : [];
    },
    async open(id) {
      const local = await o.memory.getConversation(id);
      if (local && !queue.length) return local;
      const got = await o.remote.get(id);
      if (got.ok) {
        // Anything still waiting to be sent stays in memory; the saved copy only fills in what this page has not got.
        return hydrate(got.value);
      }
      return local;
    },
    async uploadExisting() {
      if (!o.enabled()) return;
      const all = await o.memory.exportAll();
      for (const c of all.conversations) {
        queue.push({ k: "create", conv: { id: c.id, projectId: c.projectId, ...(c.documentId ? { documentId: c.documentId } : {}), title: c.title, createdAt: c.createdAt } });
        for (const m of c.messages) queue.push({ k: "append", id: c.id, message: m });
      }
      notify();
      await flush();
    },
    flush: async () => { paused = null; attempt = 0; await flush(); },
    clearQueue: () => { queue.length = 0; rejected = 0; lastError = ""; paused = null; notify(); },
    state: snapshot,
  };
}
