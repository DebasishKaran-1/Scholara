"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cloud, newBatchId, type CloudAccount, type Me } from "@/lib/store/cloud-client";
import { localCounts, localToWire, mergeCloudIntoLocal, type LocalLibrary } from "@/lib/store/cloud";
import type { SyncController } from "@/components/layout/useSync";
import { getPersistAccount, setPersistAccount } from "@/lib/ai/client/persist-flag";
import { emptyWire, type ImportReport, type WireLibrary } from "@/lib/sync/wire";

/**
 * Account and backup (M6). Everything here is a click: nothing is uploaded or changed until a button says so, a backup file is
 * downloaded before anything is sent, and the local library is never deleted. The library stays on this device either way.
 */

export const SAFETY_KEY_PREFIX = "scholara:backup:pre-cloud-restore:";

interface Props {
  onClose: () => void;
  /** The current library, with any unsaved editor text included. */
  getLibrary: () => LocalLibrary;
  /** Saves pending edits and stops autosave from overwriting what is written next. */
  prepareRestore: () => void;
  sync: SyncController;
  /** From an emailed link (#verify=… or #reset=…). */
  action?: { kind: "verify" | "reset"; token: string; email?: string } | null;
  /** From the Google sign-in redirect (#google=ok or #google=error&reason=…). */
  googleResult?: { ok: boolean; reason?: string } | null;
  /** Called after this dialog's own account state changes (sign in/up/out, delete), so a shared view elsewhere (the sidebar) can catch up. */
  onAccountChange?: () => void;
}

const GOOGLE_ERROR: Record<string, string> = {
  denied: "Sign-in was cancelled.",
  state_mismatch: "That sign-in link expired. Try again.",
  exchange_failed: "Google sign-in did not complete. Try again.",
  userinfo_failed: "Google sign-in did not complete. Try again.",
  email_not_verified: "That Google account's email address is not verified, so it can't be used to sign in.",
  rate_limited: "Too many attempts. Try again in a few minutes.",
  not_configured: "Google sign-in is not set up on this server.",
};

const download = (name: string, text: string, type = "application/json") => {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
};
const fmt = (n: { projects?: number; documents?: number; sources?: number; evidence?: number }) => `${n.projects ?? 0} projects, ${n.documents ?? 0} documents, ${n.sources ?? 0} sources, ${n.evidence ?? 0} evidence records`;

export default function AccountDialog({ onClose, getLibrary, prepareRestore, sync, action, googleResult, onAccountChange }: Props) {
  const [me, setMe] = useState<Me | null>(null);
  const [mode, setMode] = useState<"signin" | "signup" | "forgot">(action?.kind === "reset" ? "signin" : "signin");
  const [newPassword, setNewPassword] = useState("");
  const actionRan = useRef(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [report, setReport] = useState<{ batchId: string; report: ImportReport; cloud: Record<string, number>; undone?: boolean } | null>(null);
  const [persistId, setPersistId] = useState<string | null>(() => getPersistAccount());
  const [resetDone, setResetDone] = useState(false);
  const [confirm, setConfirm] = useState<"restore" | "delete" | null>(null);
  const [deletePassword, setDeletePassword] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    const r = await cloud.me();
    setMe(r.ok ? r.value : { backend: false, account: null });
    onAccountChange?.();
  }, [onAccountChange]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    ref.current?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [refresh, onClose]);

  useEffect(() => {
    if (!googleResult) return;
    if (googleResult.ok) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- a one-time result from the redirect, applied once on mount.
      setStatus("Signed in with Google.");
    } else {
      setError(GOOGLE_ERROR[googleResult.reason ?? ""] ?? "Google sign-in did not complete. Try again.");
    }
  }, [googleResult]);

  useEffect(() => {
    if (action?.kind !== "verify" || actionRan.current) return;
    actionRan.current = true;
    void cloud.verifyConfirm(action.token).then((r) => {
      setStatus(r.ok ? "Your email address is confirmed." : "");
      setError(r.ok ? "" : r.message);
      void refresh();
    });
  }, [action, refresh]);

  const account: CloudAccount | null = me?.backend ? me.account : null;
  const local = localCounts(getLibrary());

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    if (mode === "forgot") {
      const f = await cloud.resetRequest(email);
      setBusy(false);
      if (!f.ok) return setError(f.message);
      return setStatus("If that address has an account, a reset link is on its way. It works once and expires in an hour.");
    }
    const r = mode === "signin" ? await cloud.signIn(email, password) : await cloud.signUp(email, password);
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setPassword("");
    if (mode === "signup" && "emailSent" in (r.value as object) && (r.value as { emailSent?: boolean }).emailSent) setStatus("We sent a confirmation link to your email address.");
    await refresh();
  };

  const submitReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (action?.kind !== "reset") return;
    setBusy(true);
    setError("");
    const r = await cloud.resetConfirm(action.token, action.email ?? "", newPassword);
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setNewPassword("");
    actionRan.current = true;
    setResetDone(true);
    setStatus("Your password was changed and you were signed out everywhere. Sign in with the new password.");
    await refresh();
  };

  const backupFile = () => download("scholara-backup.json", JSON.stringify({ format: "scholara-local-backup-1", savedAt: Date.now(), library: localToWire(getLibrary()) }));

  const backUp = async () => {
    setBusy(true);
    setStatus("");
    setError("");
    backupFile(); // a local copy first, always
    const id = newBatchId();
    const r = await cloud.importBatch(id, localToWire(getLibrary()));
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setReport({ batchId: id, report: r.value.report, cloud: r.value.counts });
  };
  const undo = async () => {
    if (!report) return;
    setBusy(true);
    const r = await cloud.undoImport(report.batchId);
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setReport({ ...report, undone: true });
  };

  const restore = async () => {
    setBusy(true);
    setError("");
    const r = await cloud.pull(0);
    if (!r.ok) {
      setBusy(false);
      return setError(r.message);
    }
    prepareRestore();
    const merged = mergeCloudIntoLocal(getLibrary(), r.value);
    try {
      const current = window.localStorage.getItem("scholara:v1");
      if (current) window.localStorage.setItem(`${SAFETY_KEY_PREFIX}${Date.now()}`, current);
      const prev = current ? JSON.parse(current) : {};
      window.localStorage.setItem("scholara:v1", JSON.stringify({ ...prev, version: 5, savedAt: Date.now(), ...merged.library, activeDocId: prev.activeDocId ?? merged.library.projects[0]?.documents[0]?.id ?? null, activeProjectId: prev.activeProjectId ?? merged.library.projects[0]?.id ?? null }));
    } catch {
      setBusy(false);
      return setError("This device has no room left to keep a safety copy, so nothing was changed.");
    }
    window.location.reload();
  };

  const readBackupFile = async (file: File) => {
    setError("");
    try {
      const data = JSON.parse(await file.text());
      const lib = data?.library as WireLibrary | undefined;
      if (!lib || !Array.isArray(lib.projects) || !Array.isArray(lib.documents)) throw new Error("not a backup");
      prepareRestore();
      const merged = mergeCloudIntoLocal(getLibrary(), { ...emptyWire(), ...lib });
      const current = window.localStorage.getItem("scholara:v1");
      if (current) window.localStorage.setItem(`${SAFETY_KEY_PREFIX}${Date.now()}`, current);
      const prev = current ? JSON.parse(current) : {};
      window.localStorage.setItem("scholara:v1", JSON.stringify({ ...prev, version: 5, savedAt: Date.now(), ...merged.library }));
      window.location.reload();
    } catch {
      setError("That file is not a Scholara backup, or this device has no room for a safety copy. Nothing was changed.");
    }
  };

  const doDelete = async () => {
    setBusy(true);
    const r = await cloud.deleteAccount(account?.email ?? "", deletePassword);
    setBusy(false);
    if (!r.ok) return setError(r.message);
    sync.disable();
    setPersistAccount(null);
    setPersistId(null);
    setConfirm(null);
    setDeletePassword("");
    setReport(null);
    goToSignIn(); // the account (and its session) is gone
  };

  // A full navigation, deliberately, on both: a soft client transition could leave the gate's one-time session check unrun.
  const goToSignIn = () => {
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = "/sign-in";
  };
  const signOutHere = async () => { sync.disable(); setPersistAccount(null); setPersistId(null); await cloud.signOut(); goToSignIn(); };
  const signOutEverywhere = async () => { sync.disable(); setPersistAccount(null); setPersistId(null); await cloud.signOutAll(); goToSignIn(); };

  const btn = "rounded-md border border-line px-3 py-1.5 text-[12px] font-medium text-fg hover:border-accent/50 disabled:opacity-50";
  const primary = "rounded-md bg-accent-strong px-3 py-1.5 text-[12px] font-medium text-accent-ink hover:bg-accent-strong/90 disabled:bg-elevated disabled:text-muted";

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Account and backup" data-account-dialog className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-xl border border-line bg-surface p-5 text-sm shadow-2xl outline-none">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-base font-semibold">Account and backup</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md px-2 py-0.5 text-muted hover:bg-elevated hover:text-fg">×</button>
        </div>
        <p className="mt-1 text-[12px] leading-relaxed text-muted">Your library is stored on this device. Nothing is uploaded unless you press a button here, and your local library is never deleted by this window.</p>

        <section className="mt-3 rounded-lg border border-line p-3" aria-label="This device">
          <h3 className="text-xs font-medium text-fg">This device</h3>
          <p data-local-counts className="mt-1 text-[12px] text-muted">{fmt(local)}. PDF files stay on this device.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" data-backup-file onClick={backupFile} className={btn}>Download a backup file</button>
            <button type="button" data-restore-file onClick={() => fileRef.current?.click()} className={btn}>Add from a backup file…</button>
            <input ref={fileRef} type="file" accept="application/json,.json" hidden data-restore-input onChange={(e) => e.target.files?.[0] && readBackupFile(e.target.files[0])} />
          </div>
        </section>

        {me === null && <p role="status" className="mt-3 text-[12px] text-muted">Checking the account server…</p>}
        {me && !me.backend && <p data-no-backend className="mt-3 text-[12px] leading-relaxed text-muted">This copy of Scholara has no account server configured, so it works on this device only. Backup files above still work.</p>}

        {action?.kind === "reset" && !resetDone && (
          <form onSubmit={submitReset} data-reset-form className="mt-3 space-y-2" aria-label="Choose a new password">
            <h3 className="text-xs font-medium text-fg">Choose a new password</h3>
            <label className="block text-[11px] text-muted">New password (at least 10 characters)
              <input type="password" required minLength={10} autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} data-reset-password className="mt-1 w-full rounded-md border border-line bg-bg px-2 py-1.5 text-[12px] text-fg outline-none focus:border-accent/60" />
            </label>
            <button type="submit" disabled={busy} data-reset-submit className={primary}>Change password</button>
          </form>
        )}

        {me?.backend && !account && !(action?.kind === "reset" && !resetDone) && (
          <form onSubmit={submit} className="mt-3 space-y-2" aria-label={mode === "signin" ? "Sign in" : mode === "signup" ? "Create account" : "Reset password"}>
            <h3 className="text-xs font-medium text-fg">{mode === "signin" ? "Sign in" : mode === "signup" ? "Create an account" : "Reset your password"}</h3>
            {me.google && (
              <>
                <a
                  href="/api/auth/google"
                  data-google-signin
                  className="flex h-8 w-full items-center justify-center gap-2 rounded-md border border-line text-[12px] font-medium text-fg hover:border-accent/50"
                >
                  <svg width="14" height="14" viewBox="0 0 48 48" aria-hidden="true">
                    <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.9 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13 17.7 9.5 24 9.5z" />
                    <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.6H24v9.1h12.6c-.5 3-2.2 5.4-4.7 7.1l7.3 5.6c4.3-3.9 6.8-9.7 6.8-17.2z" />
                    <path fill="#FBBC05" d="M10.5 19.3a14.2 14.2 0 0 0 0 9.1l-7.9 6.1a24 24 0 0 1 0-21.3z" />
                    <path fill="#34A853" d="M24 48c6.3 0 11.6-2.1 15.5-5.6l-7.3-5.6c-2.1 1.4-4.8 2.2-8.2 2.2-6.3 0-11.6-3.5-13.5-9.3l-7.9 6.1C6.5 42.6 14.6 48 24 48z" />
                  </svg>
                  Continue with Google
                </a>
                <div className="flex items-center gap-2 text-[11px] text-muted" aria-hidden><span className="h-px flex-1 bg-line" />or<span className="h-px flex-1 bg-line" /></div>
              </>
            )}
            <label className="block text-[11px] text-muted">Email
              <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} data-account-email className="mt-1 w-full rounded-md border border-line bg-bg px-2 py-1.5 text-[12px] text-fg outline-none focus:border-accent/60" />
            </label>
            {mode !== "forgot" && <label className="block text-[11px] text-muted">Password{mode === "signup" ? " (at least 10 characters)" : ""}
              <input type="password" required minLength={mode === "signup" ? 10 : 1} autoComplete={mode === "signin" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} data-account-password className="mt-1 w-full rounded-md border border-line bg-bg px-2 py-1.5 text-[12px] text-fg outline-none focus:border-accent/60" />
            </label>}
            <div className="flex items-center gap-3">
              <button type="submit" disabled={busy} data-account-submit className={primary}>{mode === "signin" ? "Sign in" : mode === "signup" ? "Create account" : "Send reset link"}</button>
              <button type="button" onClick={() => { setMode(mode === "signin" ? "signup" : "signin"); setError(""); setStatus(""); }} className="text-[12px] text-muted underline hover:text-fg">{mode === "signin" ? "Create an account" : "I have an account"}</button>
              {mode === "signin" && <button type="button" data-forgot onClick={() => { setMode("forgot"); setError(""); setStatus(""); }} className="text-[12px] text-muted underline hover:text-fg">Forgot password?</button>}
            </div>
          </form>
        )}

        {account && (
          <section className="mt-3 space-y-2 rounded-lg border border-line p-3" aria-label="Your account">
            <h3 className="text-xs font-medium text-fg">Signed in as <span data-account-email-shown>{account.email}</span></h3>
            {me?.backend && me.mail && (
              <p data-email-state className="text-[11px] text-muted">
                {account.emailVerified ? "Email address confirmed." : <>Email address not confirmed. <button type="button" data-send-verify onClick={async () => { const v = await cloud.verifyRequest(); setError(v.ok ? "" : v.message); setStatus(v.ok ? "Confirmation email sent." : ""); }} className="underline hover:text-fg">Send a confirmation email</button></>}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="button" data-backup-up disabled={busy} onClick={backUp} className={primary}>Back up this library to my account</button>
              <button type="button" data-restore-down disabled={busy} onClick={() => setConfirm("restore")} className={btn}>Add my account&apos;s library to this device…</button>
            </div>
            <label className="flex items-start gap-2 rounded-md border border-line bg-bg p-2 text-[12px] text-fg">
              <input type="checkbox" data-sync-toggle checked={sync.enabledFor === account.id} onChange={(e) => (e.target.checked ? sync.enable(account.id) : sync.disable())} className="mt-0.5" />
              <span>Keep this device in sync with my account
                <span className="block text-[11px] leading-relaxed text-muted">Changes upload automatically and changes from your other devices arrive here. If the same document is edited in two places, both versions are kept. Works offline and catches up later. Your local library is never deleted.</span>
                {sync.enabledFor === account.id && <span data-sync-line className="mt-1 block text-[11px] text-muted">{sync.status === "synced" ? `Synced${sync.lastSyncAt ? ` at ${new Date(sync.lastSyncAt).toLocaleTimeString()}` : ""}.` : sync.status === "syncing" ? "Syncing…" : sync.message || sync.status}</span>}
              </span>
            </label>
            <label className="flex items-start gap-2 rounded-md border border-line bg-bg p-2 text-[12px] text-fg">
              <input type="checkbox" data-persist-toggle checked={persistId === account.id} onChange={(e) => { const id = e.target.checked ? account.id : null; setPersistAccount(id); setPersistId(id); }} className="mt-0.5" />
              <span>Save my AI conversations to my account
                <span className="block text-[11px] leading-relaxed text-muted">Off by default, and separate from library sync, because a conversation can contain excerpts of your documents and sources. When on, new messages are saved to your account and the latest conversation of a document comes back after a refresh or on another device. Turning it off stops saving; conversations already saved stay until you delete them or your account.</span>
              </span>
            </label>
            <p className="text-[11px] leading-relaxed text-muted">Backing up first downloads a backup file, then copies your records to your account with their ids unchanged. Repeating it changes nothing. PDF files are not uploaded yet.</p>
            {report && (
              <div data-backup-report role="status" className="rounded-md border border-line bg-bg p-2 text-[11px] leading-relaxed text-muted">
                {report.undone ? (
                  <p>This backup was undone. Nothing it added remains in your account.</p>
                ) : (
                  <>
                    <p className="text-fg">Backup finished.</p>
                    <p>Added: {fmt(report.report.created)}. Already there: {fmt(report.report.unchanged)}.</p>
                    <p data-verify>{report.cloud.documents === local.documents && report.cloud.sources === local.sources && report.cloud.evidence === local.evidence ? "Check: your account now holds the same number of documents, sources and evidence records as this device." : `Check: your account holds ${fmt(report.cloud)} (it may include records from other devices).`}</p>
                    {report.report.conflictedCopies.length > 0 && <p>{report.report.conflictedCopies.length} document(s) differed from the account copy; the older text was kept as a “conflicted copy”.</p>}
                    <button type="button" data-undo-backup disabled={busy} onClick={undo} className="mt-1 underline hover:text-fg">Undo this backup</button>
                  </>
                )}
              </div>
            )}
            <div className="flex flex-wrap gap-3 text-[12px]">
              <a href="/api/account/export" data-export-link className="text-muted underline hover:text-fg">Download my account data</a>
              <button type="button" onClick={signOutHere} data-sign-out className="text-muted underline hover:text-fg">Sign out</button>
              <button type="button" onClick={signOutEverywhere} className="text-muted underline hover:text-fg">Sign out everywhere</button>
              <button type="button" onClick={() => setConfirm("delete")} className="text-red-300 underline hover:text-red-200">Delete my account…</button>
            </div>
          </section>
        )}

        {confirm === "restore" && (
          <div role="alertdialog" aria-label="Confirm" className="mt-3 rounded-lg border border-line bg-bg p-3 text-[12px]">
            <p className="text-fg">Add your account&apos;s library to this device?</p>
            <p className="mt-1 text-muted">Records that exist only in your account are added. If the same document differs, both versions are kept. Nothing on this device is removed, and a safety copy of the current library is stored first. The page then reloads.</p>
            <div className="mt-2 flex gap-2"><button type="button" onClick={() => setConfirm(null)} className={btn}>Cancel</button><button type="button" data-confirm-restore onClick={restore} className={primary}>Add to this device</button></div>
          </div>
        )}
        {confirm === "delete" && (
          <div role="alertdialog" aria-label="Confirm" className="mt-3 rounded-lg border border-red-400/40 bg-bg p-3 text-[12px]">
            <p className="text-fg">Delete your account permanently?</p>
            <p className="mt-1 text-muted">Everything stored in your account is removed and cannot be recovered. Your library on this device is not affected.</p>
            <label className="mt-2 block text-[11px] text-muted">Enter your password
              <input type="password" autoComplete="current-password" value={deletePassword} onChange={(e) => setDeletePassword(e.target.value)} data-delete-password className="mt-1 w-full rounded-md border border-line bg-surface px-2 py-1.5 text-[12px] text-fg outline-none focus:border-accent/60" />
            </label>
            <div className="mt-2 flex gap-2"><button type="button" onClick={() => setConfirm(null)} className={btn}>Keep my account</button><button type="button" data-confirm-delete disabled={busy || !deletePassword} onClick={doDelete} className="rounded-md bg-red-500/80 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-red-500 disabled:opacity-50">Delete account</button></div>
          </div>
        )}

        <p role="alert" data-account-error className="mt-2 min-h-[1rem] text-[12px] text-amber-200">{error}</p>
        <p role="status" data-account-status className="text-[12px] text-muted">{status}</p>
      </div>
    </div>,
    document.body,
  );
}
