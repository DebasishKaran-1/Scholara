import type { ImportReport, PullResult, PushResult, WireLibrary } from "../sync/wire";

/** Browser-side calls to the account and library routes. Same-origin, JSON, cookies only; no token is ever held by page scripts. */

export interface CloudAccount {
  id: string;
  email: string;
  displayName: string;
  emailVerified?: boolean;
}
export type Me = { backend: false; account: null } | { backend: true; account: CloudAccount | null; mail?: boolean; authMode?: "server" | "client"; google?: boolean; otp?: boolean };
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

let authMode: "server" | "client" = "server";
/** The body fields that carry a password: the password itself, or its browser-side stretch when the server runs in client mode. */
async function secret(email: string, password: string): Promise<{ password: string; kdf?: string }> {
  if (authMode !== "client") return { password };
  const { deriveClientKey, CLIENT_KDF } = await import("./client-kdf");
  return { password: await deriveClientKey(email, password), kdf: CLIENT_KDF };
}

export const cloud = {
  me: async () => {
    const r = await call<Me>("/api/auth/me");
    if (r.ok && r.value.backend && r.value.authMode) authMode = r.value.authMode;
    return r;
  },
  signUp: async (email: string, password: string) => call<{ account: CloudAccount }>("/api/auth/signup", { method: "POST", body: { email, ...(await secret(email, password)) } }),
  signIn: async (email: string, password: string) => call<{ account: CloudAccount }>("/api/auth/signin", { method: "POST", body: { email, ...(await secret(email, password)) } }),
  otpSend: (email: string) => call<{ ok: true; sent: boolean }>("/api/auth/otp/send", { method: "POST", body: { email } }),
  otpVerify: (email: string, code: string, displayName?: string) => call<{ account: CloudAccount }>("/api/auth/otp/verify", { method: "POST", body: { email, code, displayName } }),
  verifyRequest: () => call<{ ok: true; alreadyVerified?: boolean }>("/api/auth/verify/request", { method: "POST", body: {} }),
  verifyConfirm: (token: string) => call<{ ok: true }>("/api/auth/verify/confirm", { method: "POST", body: { token } }),
  resetRequest: (email: string) => call<{ ok: true }>("/api/auth/reset/request", { method: "POST", body: { email } }),
  resetConfirm: async (token: string, email: string, password: string) => call<{ ok: true }>("/api/auth/reset/confirm", { method: "POST", body: { token, ...(await secret(email, password)) } }),
  signOut: () => call<{ ok: true }>("/api/auth/signout", { method: "POST" }),
  signOutAll: () => call<{ ok: true }>("/api/auth/signout-all", { method: "POST" }),
  deleteAccount: async (email: string, password: string) => call<{ ok: true }>("/api/account/delete", { method: "POST", body: await secret(email, password) }),
  counts: () => call<{ counts: Record<keyof WireLibrary, number> }>("/api/sync/counts"),
  importBatch: (batchId: string, library: WireLibrary) => call<{ report: ImportReport; counts: Record<keyof WireLibrary, number> }>("/api/import/batch", { method: "POST", body: { batchId, library } }),
  undoImport: (batchId: string) => call<{ removed: Record<keyof WireLibrary, number> }>("/api/import/undo", { method: "POST", body: { batchId } }),
  push: (library: WireLibrary) => call<PushResult>("/api/sync/push", { method: "POST", body: library }),
  pull: (cursor = 0) => call<PullResult>(`/api/sync/pull?cursor=${cursor}`),
};

/** Retries transient failures (no connection, 5xx) with a short growing delay. Anything else is returned at once. */
async function withRetry<T>(fn: () => Promise<ApiResult<T>>, tries = 3, delayMs = 500): Promise<ApiResult<T>> {
  let r = await fn();
  for (let i = 1; i < tries && !r.ok && (r.status === 0 || r.status >= 500); i++) {
    await new Promise((res) => setTimeout(res, delayMs * 2 ** (i - 1)));
    r = await fn();
  }
  return r;
}

/** A request to a signed storage URL: no cookies, only the headers the server said to send (the browser adds Content-Length itself). */
async function signed<T>(url: string, method: "PUT" | "GET", opts: { body?: ArrayBuffer; headers?: Record<string, string>; as: "json" | "bytes" }): Promise<ApiResult<T>> {
  try {
    const headers = Object.fromEntries(Object.entries(opts.headers ?? {}).filter(([k]) => k.toLowerCase() !== "content-length"));
    const r = await fetch(url, { method, mode: "cors", credentials: "omit", headers, body: opts.body });
    if (!r.ok) return { ok: false, status: r.status, code: "storage", message: "The file store refused the request." };
    return { ok: true, value: (opts.as === "bytes" ? await r.arrayBuffer() : null) as T };
  } catch {
    return { ok: false, status: 0, code: "network", message: "The file store could not be reached." };
  }
}

export const filesApi = {
  list: () => call<{ files: import("./pdf-sync").ServerPdf[]; usedBytes: number; quotaBytes: number; storage?: "available" | "unavailable" }>("/api/files"),
  pushMeta: (lib: Pick<WireLibrary, "pdfFiles">) => call<PushResult>("/api/sync/push", { method: "POST", body: lib }),
  /**
   * Uploads through a signed URL straight to storage when the server offers one, then asks the server to verify it. If the direct
   * route fails to connect (for example the bucket's CORS rule is missing) the bytes go through the server instead.
   */
  async upload(id: string, bytes: ArrayBuffer): Promise<ApiResult<unknown>> {
    const e = encodeURIComponent(id);
    const plan = await call<{ mode: "signed" | "direct"; url?: string; headers?: Record<string, string> }>(`/api/files/${e}/upload-url`, { method: "POST", body: {} });
    if (!plan.ok) return plan;
    if (plan.value.mode === "signed" && plan.value.url) {
      const put = await withRetry(() => signed<null>(plan.value.url!, "PUT", { body: bytes, headers: plan.value.headers, as: "json" }));
      if (put.ok) return withRetry(() => call(`/api/files/${e}/complete`, { method: "POST", body: {} }));
      if (put.status !== 0) return put; // the store answered and said no: do not hide that behind a second path
    }
    return withRetry(() => raw<unknown>(`/api/files/${e}`, { method: "PUT", body: bytes, type: "application/pdf", as: "json" }));
  },
  async download(id: string): Promise<ApiResult<ArrayBuffer>> {
    const e = encodeURIComponent(id);
    const plan = await call<{ mode: "signed" | "direct"; url?: string }>(`/api/files/${e}/url`);
    if (!plan.ok) return plan;
    if (plan.value.mode === "signed" && plan.value.url) {
      const got = await withRetry(() => signed<ArrayBuffer>(plan.value.url!, "GET", { as: "bytes" }));
      if (got.ok || got.status !== 0) return got;
    }
    return withRetry(() => raw<ArrayBuffer>(`/api/files/${e}`, { method: "GET", as: "bytes" }));
  },
  remove: (id: string) => call<unknown>(`/api/files/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

export const newBatchId = (): string => `batch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
