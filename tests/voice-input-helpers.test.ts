import { describe, expect, it } from "vitest";
import { appendTranscript, blocksShortcut, blocksUnlessFocused, isMacPlatform, isRecordingTooShort, matchesVoiceShortcut, MIME_CANDIDATES, permissionMessage, pickMimeTypeFrom } from "../components/research/voice-input-helpers";

describe("appendTranscript", () => {
  it("uses the transcript alone when the draft is empty", () => {
    expect(appendTranscript("", "hello there")).toBe("hello there");
    expect(appendTranscript("   ", "hello there")).toBe("hello there");
  });

  it("appends after the existing draft, never overwriting it", () => {
    expect(appendTranscript("Please check", "the citation on page 4.")).toBe("Please check the citation on page 4.");
  });

  it("collapses trailing whitespace before joining, instead of doubling it", () => {
    expect(appendTranscript("Please check   ", "the citation.")).toBe("Please check the citation.");
    expect(appendTranscript("Please check\n", "the citation.")).toBe("Please check the citation.");
  });
});

describe("pickMimeTypeFrom", () => {
  it("picks the first supported candidate, most-preferred first", () => {
    const supported = new Set(["audio/webm", "audio/mp4"]);
    expect(pickMimeTypeFrom(MIME_CANDIDATES, (t) => supported.has(t))).toBe("audio/webm");
  });

  it("falls back down the list when earlier candidates are unsupported (e.g. Safari/WebKit, which has no webm)", () => {
    const supported = new Set(["audio/mp4"]);
    expect(pickMimeTypeFrom(MIME_CANDIDATES, (t) => supported.has(t))).toBe("audio/mp4");
  });

  it("returns null when nothing is supported", () => {
    expect(pickMimeTypeFrom(MIME_CANDIDATES, () => false)).toBeNull();
  });
});

describe("isMacPlatform", () => {
  it("recognises macOS, iPhone and iPad", () => {
    expect(isMacPlatform("", "MacIntel")).toBe(true);
    expect(isMacPlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", "iPhone")).toBe(true);
    expect(isMacPlatform("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)", "")).toBe(true);
  });

  it("does not mistake Windows or Linux for Mac", () => {
    expect(isMacPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Win32")).toBe(false);
    expect(isMacPlatform("Mozilla/5.0 (X11; Linux x86_64)", "Linux x86_64")).toBe(false);
  });
});

describe("matchesVoiceShortcut", () => {
  const base = { key: "v", metaKey: false, shiftKey: false, ctrlKey: false, altKey: false };

  it("matches Cmd+Shift+V on Mac, and only that combination", () => {
    expect(matchesVoiceShortcut({ ...base, metaKey: true, shiftKey: true }, true)).toBe(true);
    expect(matchesVoiceShortcut({ ...base, metaKey: true }, true)).toBe(false); // bare Cmd+V (paste) must not trigger it
    expect(matchesVoiceShortcut({ ...base, ctrlKey: true, shiftKey: true }, true)).toBe(false); // Ctrl+Shift+V is the other platform's shortcut
    expect(matchesVoiceShortcut({ ...base, metaKey: true, shiftKey: true, altKey: true }, true)).toBe(false);
  });

  it("matches Ctrl+Shift+V on Windows/Linux, and only that combination", () => {
    expect(matchesVoiceShortcut({ ...base, ctrlKey: true, shiftKey: true }, false)).toBe(true);
    expect(matchesVoiceShortcut({ ...base, ctrlKey: true }, false)).toBe(false);
    expect(matchesVoiceShortcut({ ...base, metaKey: true, shiftKey: true }, false)).toBe(false);
  });

  it("is case-insensitive on the key and ignores every other key", () => {
    expect(matchesVoiceShortcut({ ...base, key: "V", ctrlKey: true, shiftKey: true }, false)).toBe(true);
    expect(matchesVoiceShortcut({ ...base, key: "b", ctrlKey: true, shiftKey: true }, false)).toBe(false);
  });
});

describe("blocksShortcut", () => {
  const input = { tagName: "TEXTAREA" };
  it("never blocks when nothing is focused, or the chat composer's own input is focused", () => {
    expect(blocksShortcut(null, input)).toBe(false);
    expect(blocksShortcut(input, input)).toBe(false);
  });

  it("blocks while typing in a different input, textarea or contenteditable element", () => {
    expect(blocksShortcut({ tagName: "INPUT" }, input)).toBe(true);
    expect(blocksShortcut({ tagName: "TEXTAREA" }, input)).toBe(true); // a different textarea instance than `input`
    expect(blocksShortcut({ tagName: "DIV", isContentEditable: true }, input)).toBe(true);
  });

  it("does not block ordinary elements such as buttons or the document body", () => {
    expect(blocksShortcut({ tagName: "BUTTON" }, input)).toBe(false);
    expect(blocksShortcut({ tagName: "BODY" }, input)).toBe(false);
  });
});

describe("blocksUnlessFocused", () => {
  const ownInput = { tagName: "DIV", isContentEditable: true };

  it("does not block when the given element is itself focused", () => {
    expect(blocksUnlessFocused(ownInput, ownInput)).toBe(false);
  });

  it("blocks when anything else is focused, including a plain button", () => {
    expect(blocksUnlessFocused({ tagName: "TEXTAREA" }, ownInput)).toBe(true);
    expect(blocksUnlessFocused({ tagName: "BUTTON" }, ownInput)).toBe(true);
  });

  it("blocks when nothing is focused, unlike the loose blocksShortcut", () => {
    expect(blocksUnlessFocused(null, ownInput)).toBe(true);
  });

  it("blocks when the owner itself has no element yet (not mounted)", () => {
    expect(blocksUnlessFocused(ownInput, null)).toBe(true);
    expect(blocksUnlessFocused(null, null)).toBe(true);
  });
});

describe("permissionMessage", () => {
  it("maps known getUserMedia DOMException names to clear, specific messages", () => {
    expect(permissionMessage(new DOMException("", "NotAllowedError"))).toMatch(/denied/i);
    expect(permissionMessage(new DOMException("", "PermissionDeniedError"))).toMatch(/denied/i);
    expect(permissionMessage(new DOMException("", "NotFoundError"))).toMatch(/no microphone/i);
    expect(permissionMessage(new DOMException("", "NotReadableError"))).toMatch(/could not be started/i);
  });

  it("falls back to a generic message for anything else, without exposing internals", () => {
    expect(permissionMessage(new Error("boom"))).toBe("Could not access the microphone.");
    expect(permissionMessage(undefined)).toBe("Could not access the microphone.");
  });
});

describe("isRecordingTooShort", () => {
  it("flags a recording under the minimum duration, or with no captured bytes", () => {
    expect(isRecordingTooShort(100, 500)).toBe(true);
    expect(isRecordingTooShort(1000, 0)).toBe(true);
  });

  it("accepts a recording that is long enough and has bytes", () => {
    expect(isRecordingTooShort(1000, 500)).toBe(false);
  });
});
