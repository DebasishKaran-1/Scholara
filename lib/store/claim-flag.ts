/**
 * Which accounts this browser has already offered (or completed) the one-time guest-data claim for (M-gate). Keyed by account
 * id, not email, so a renamed or re-verified address still only gets asked once per account. Stored on this device only.
 */
const KEY = "scholara:claimed-accounts";

function readSet(): Set<string> {
  try {
    const raw = window.localStorage.getItem(KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export const hasClaimed = (accountId: string): boolean => readSet().has(accountId);

export const markClaimed = (accountId: string): void => {
  try {
    const s = readSet();
    s.add(accountId);
    window.localStorage.setItem(KEY, JSON.stringify([...s]));
  } catch {
    /* storage blocked: the prompt may show again next time, which is safe (the import itself is idempotent) */
  }
};
