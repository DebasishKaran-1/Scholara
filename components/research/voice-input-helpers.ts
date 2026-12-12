/**
 * Pure helpers for useVoiceInput.ts, kept free of the DOM/MediaRecorder/React so they can be unit-tested in Vitest's
 * plain Node environment (this project has no component/DOM test setup; see vitest.config.ts).
 */

/** Keeps whatever the user had already typed: the transcript is appended after it, never replacing it. */
export function appendTranscript(existing: string, transcript: string): string {
  const base = existing.replace(/\s+$/, "");
  if (!base) return transcript;
  return `${base} ${transcript}`;
}

/** Audio formats Scholara's recorder tries, most preferred first. Groq accepts webm, ogg and mp4 (among others). */
export const MIME_CANDIDATES: readonly string[] = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"];

export function pickMimeTypeFrom(candidates: readonly string[], isSupported: (t: string) => boolean): string | null {
  return candidates.find((t) => isSupported(t)) ?? null;
}

export function isMacPlatform(userAgent: string, platform: string): boolean {
  return /Mac|iPhone|iPad/.test(platform || userAgent);
}

export interface ShortcutKeys {
  key: string;
  metaKey: boolean;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}

/** ⌘+Shift+V on Mac, Ctrl+Shift+V on Windows/Linux — and nothing else (so a bare ⌘+V paste never triggers it). */
export function matchesVoiceShortcut(e: ShortcutKeys, isMac: boolean): boolean {
  if (e.key.toLowerCase() !== "v") return false;
  return isMac ? e.metaKey && e.shiftKey && !e.ctrlKey && !e.altKey : e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey;
}

/** True when the shortcut should be swallowed: focus is on some OTHER text field than the chat composer's own input. */
export function blocksShortcut(target: { tagName?: string; isContentEditable?: boolean } | null, ownInput: unknown): boolean {
  if (!target) return false;
  const isTextField = target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable === true;
  return isTextField && (target as unknown) !== ownInput;
}

/**
 * Strict variant of `blocksShortcut`, for a voice-input instance that shares the page with another one (the
 * document editor's, alongside the AI Chat composer's): fires only when `ownInput` is itself the focused element,
 * rather than whenever some *other* text field isn't focused. This keeps two independent instances from both
 * reacting to the same keypress when neither owns focus (e.g. a toolbar button was just clicked).
 */
export function blocksUnlessFocused(target: unknown, ownInput: unknown): boolean {
  return ownInput == null || target !== ownInput;
}

/** A user-facing message for a getUserMedia() rejection, without exposing any implementation detail. */
export function permissionMessage(e: unknown): string {
  const name = e instanceof DOMException ? e.name : "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") return "Microphone access was denied. Allow microphone access in your browser's site settings to use voice input.";
  if (name === "NotFoundError" || name === "DevicesNotFoundError") return "No microphone was found on this device.";
  if (name === "NotReadableError" || name === "TrackStartError") return "The microphone could not be started. It may be in use by another application.";
  return "Could not access the microphone.";
}

export const MIN_RECORDING_MS = 300;

export function isRecordingTooShort(elapsedMs: number, blobSize: number): boolean {
  return elapsedMs < MIN_RECORDING_MS || blobSize === 0;
}
