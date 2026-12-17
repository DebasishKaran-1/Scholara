"use client";
import { useEffect, useState } from "react";
import { cloud, newBatchId, type CloudAccount } from "@/lib/store/cloud-client";
import { localCounts, localToWire, mergeCloudIntoLocal, type LocalLibrary } from "@/lib/store/cloud";
import { hasClaimed, markClaimed } from "@/lib/store/claim-flag";
import { BLANK_CONTENT } from "@/lib/documents";

/** A brand-new account's untouched default scaffold (one project, one blank document) is not "found work" — only
 * offer the claim prompt once there is something a user actually typed, or added, to migrate. */
const isUntouchedScaffold = (l: LocalLibrary) =>
  l.sources.length === 0 &&
  l.evidence.length === 0 &&
  l.projects.length <= 1 &&
  l.projects.every((p) => p.documents.length <= 1 && p.documents.every((d) => d.content.trim() === BLANK_CONTENT));

/**
 * The one-time "claim your guest work" prompt (M-gate). The sign-in gate means a visitor's local library may predate any
 * account; this offers to add it once per account, per browser, and never touches the local copy until the server confirms
 * the import, at which point it is replaced by the now-authoritative (guest + any existing account data) merged copy.
 */

interface Props {
  account: CloudAccount;
  getLibrary: () => LocalLibrary;
  prepareRestore: () => void;
}

export default function GuestClaimPrompt({ account, getLibrary, prepareRestore }: Props) {
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [counts, setCounts] = useState<{ projects: number; documents: number; sources: number; evidence: number } | null>(null);

  useEffect(() => {
    if (hasClaimed(account.id)) return;
    const library = getLibrary();
    if (isUntouchedScaffold(library)) {
      markClaimed(account.id); // nothing to claim; never ask for this account again
      return;
    }
    const c = localCounts(library);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time check on mount/account change, not a render-time computation.
    setCounts(c);
    setVisible(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- getLibrary is a stable ref from Workspace; re-running on it would re-show the prompt on every keystroke.
  }, [account.id]);

  if (!visible) return null;

  const addToAccount = async () => {
    setBusy(true);
    setError("");
    prepareRestore();
    const r = await cloud.importBatch(newBatchId(), localToWire(getLibrary()));
    if (!r.ok) {
      setBusy(false);
      return setError(r.message);
    }
    const pulled = await cloud.pull(0);
    if (!pulled.ok) {
      setBusy(false);
      return setError(pulled.message);
    }
    const merged = mergeCloudIntoLocal(getLibrary(), pulled.value);
    try {
      const current = window.localStorage.getItem("scholara:v1");
      const prev = current ? JSON.parse(current) : {};
      window.localStorage.setItem("scholara:v1", JSON.stringify({ ...prev, version: 5, savedAt: Date.now(), ...merged.library }));
    } catch {
      setBusy(false);
      return setError("This device has no room left to finish adding your work. Nothing was changed.");
    }
    markClaimed(account.id);
    window.location.reload();
  };

  const skip = () => {
    markClaimed(account.id);
    setVisible(false);
  };

  return (
    <div role="dialog" aria-modal="false" aria-label="Add your browser's work to your account" data-claim-prompt className="fixed inset-x-0 bottom-0 z-50 flex justify-center p-4">
      <div className="w-full max-w-md rounded-xl border border-line bg-surface p-4 text-sm shadow-2xl">
        <p className="font-medium text-fg">We found work saved in this browser.</p>
        {counts && (
          <p className="mt-1 text-[12px] text-muted">
            {counts.projects} project{counts.projects === 1 ? "" : "s"}, {counts.documents} document{counts.documents === 1 ? "" : "s"}, {counts.sources} source{counts.sources === 1 ? "" : "s"}, {counts.evidence} evidence record{counts.evidence === 1 ? "" : "s"}.
          </p>
        )}
        <p className="mt-1 text-[12px] text-muted">Add it to your account?</p>
        {error && <p role="alert" className="mt-2 text-[12px] text-red-300">{error}</p>}
        <div className="mt-3 flex justify-end gap-2">
          <button type="button" data-claim-skip onClick={skip} disabled={busy} className="rounded-md border border-line px-3 py-1.5 text-[12px] font-medium text-fg hover:border-primary/50 disabled:opacity-50">Not now</button>
          <button type="button" data-claim-add onClick={addToAccount} disabled={busy} className="rounded-md bg-accent-strong px-3 py-1.5 text-[12px] font-medium text-accent-ink hover:bg-accent-strong/90 disabled:bg-elevated disabled:text-muted">
            {busy ? "Adding…" : "Add it"}
          </button>
        </div>
      </div>
    </div>
  );
}
