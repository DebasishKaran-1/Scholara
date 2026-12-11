import type { ImportReport, PullResult, PushResult, WireLibrary } from "../sync/wire";

/** Browser-side calls to the account and library routes. Same-origin, JSON, cookies only; no token is ever held by page scripts. */

export interface CloudAccount {
  id: string;
  email: string;
  displayName: string;
  emailVerified?: boolean;
}
export type Me = { backend: false; account: null } | { backend: true; account: CloudAccount | null; mail?: boolean };
export type ApiResult<T> = { ok: true; value: T } | { ok: false; status: number; code: string; message: string };

async function raw<T>(path: string, init: { method: string; body?: BodyInit; type?: string; as: "json" | "bytes" }): Promise<ApiResult<T>> {
  try {
    const r = await fetch(path, { method: init.method, credentials: "same-origin", headers: init.type ? { "content-type": init.type } : undefined, body: init.body });
    if (r.ok) return { ok: true, value: (init.as === "bytes" ? await r.arrayBuffer() : await r.json().catch(() => null)) as T };
    const data = await r.json().catch(() => null);
    return { ok: false, status: r.status, code: data?.error?.code ?? "error", message: data?.error?.message ?? "The request failed." };
  } catch {
    return { ok: false, status: 0, code: "network", message: "The server could not be reached." };
  }
}

async function call<T>(path: string, init?: { method?: string; body?: unknown }): Promise<ApiResult<T>> {
  try {
    const r = await fetch(path, { method: init?.method ?? "GET", credentials: "same-origin", headers: init?.body !== undefined ? { "content-type": "application/json" } : undefined, body: init?.body !== undefined ? JSON.stringify(init.body) : undefined });
    const data = await r.json().catch(() => null);
    if (r.ok) return { ok: true, value: data as T };
    return { ok: false, status: r.status, code: data?.error?.code ?? "error", message: data?.error?.message ?? "The request failed." };
  } catch {
    return { ok: false, status: 0, code: "network", message: "The server could not be reached." };
  }
}

export const cloud = {
  me: () => call<Me>("/api/auth/me"),
  signUp: (email: string, password: string) => call<{ account: CloudAccount }>("/api/auth/signup", { method: "POST", body: { email, password } }),
  signIn: (email: string, password: string) => call<{ account: CloudAccount }>("/api/auth/signin", { method: "POST", body: { email, password } }),
  verifyRequest: () => call<{ ok: true; alreadyVerified?: boolean }>("/api/auth/verify/request", { method: "POST", body: {} }),
  verifyConfirm: (token: string) => call<{ ok: true }>("/api/auth/verify/confirm", { method: "POST", body: { token } }),
  resetRequest: (email: string) => call<{ ok: true }>("/api/auth/reset/request", { method: "POST", body: { email } }),
  resetConfirm: (token: string, password: string) => call<{ ok: true }>("/api/auth/reset/confirm", { method: "POST", body: { token, password } }),
  signOut: () => call<{ ok: true }>("/api/auth/signout", { method: "POST" }),
  signOutAll: () => call<{ ok: true }>("/api/auth/signout-all", { method: "POST" }),
  deleteAccount: (password: string) => call<{ ok: true }>("/api/account/delete", { method: "POST", body: { password } }),
  counts: () => call<{ counts: Record<keyof WireLibrary, number> }>("/api/sync/counts"),
  importBatch: (batchId: string, library: WireLibrary) => call<{ report: ImportReport; counts: Record<keyof WireLibrary, number> }>("/api/import/batch", { method: "POST", body: { batchId, library } }),
  undoImport: (batchId: string) => call<{ removed: Record<keyof WireLibrary, number> }>("/api/import/undo", { method: "POST", body: { batchId } }),
  push: (library: WireLibrary) => call<PushResult>("/api/sync/push", { method: "POST", body: library }),
  pull: (cursor = 0) => call<PullResult>(`/api/sync/pull?cursor=${cursor}`),
};

export const filesApi = {
  list: () => call<{ files: import("./pdf-sync").ServerPdf[]; usedBytes: number; quotaBytes: number }>("/api/files"),
  pushMeta: (lib: Pick<WireLibrary, "pdfFiles">) => call<PushResult>("/api/sync/push", { method: "POST", body: lib }),
  upload: (id: string, bytes: ArrayBuffer) => raw<unknown>(`/api/files/${encodeURIComponent(id)}`, { method: "PUT", body: bytes, type: "application/pdf", as: "json" }),
  download: (id: string) => raw<ArrayBuffer>(`/api/files/${encodeURIComponent(id)}`, { method: "GET", as: "bytes" }),
  remove: (id: string) => call<unknown>(`/api/files/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

export const newBatchId = (): string => `batch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
