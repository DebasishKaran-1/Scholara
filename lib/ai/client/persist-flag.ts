/**
 * Whether AI conversations are saved to the account. Off by default and separate from library sync, because a conversation can
 * contain excerpts of the user's documents and sources. Stored on this device only; the value is the account id it was turned on for.
 */
export const PERSIST_KEY = "scholara:ai-persist:account";
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const getPersistAccount = (): string | null => {
  try { return window.localStorage.getItem(PERSIST_KEY); } catch { return null; }
};
export const setPersistAccount = (id: string | null): void => {
  try { if (id) window.localStorage.setItem(PERSIST_KEY, id); else window.localStorage.removeItem(PERSIST_KEY); } catch { /* storage blocked: stays off */ }
  emit();
};
export const subscribePersist = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};
export const getPersistServerSnapshot = (): string | null => null;
