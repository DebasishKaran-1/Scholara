import { useCallback, useEffect, useRef, useState } from "react";
import { transcribeAudio } from "@/lib/ai/client/transcribe-client";
import { blocksShortcut, blocksUnlessFocused, isMacPlatform, isRecordingTooShort, matchesVoiceShortcut, MIME_CANDIDATES, permissionMessage, pickMimeTypeFrom } from "@/components/research/voice-input-helpers";

/**
 * Voice-to-text for the AI Chat composer (MediaRecorder → POST /api/ai/transcribe → Groq Whisper).
 *
 * Lifecycle: idle → requesting (mic permission) → recording → processing (upload + transcribe) → idle, with an
 * "error" state reachable from any step. `toggle()` is what the mic button and the keyboard shortcut both call:
 * idle/error starts a recording, recording stops it (and transcribes what was captured). `cancel()` discards the
 * recording instead of transcribing it. Mic tracks and the audio context are released on stop, cancel, an error, and
 * on unmount — never left running. No audio is ever written to storage: the blob lives only in memory for the one
 * upload, and is dropped once transcribe() resolves either way.
 */

export type VoiceState = "idle" | "requesting" | "recording" | "processing" | "error";

export interface UseVoiceInputOptions {
  /** Called once with the finished transcript. Never called with empty or whitespace-only text. */
  onTranscript: (text: string) => void;
  /** The element the keyboard shortcut still fires from while focused (the chat textarea). Any OTHER focused text field blocks it. */
  inputRef?: React.RefObject<HTMLElement | null>;
  /** True when voice input should not run at all (AI off, or no chat input in this mode): the shortcut becomes a no-op and the mic button should be hidden/disabled by the caller. */
  disabled?: boolean;
  /** Recording auto-stops (and transcribes what was captured) at this length. Default 120s, Scholara's own cap. */
  maxDurationSeconds?: number;
  /**
   * When another `useVoiceInput` instance exists elsewhere on the same page (the document editor's, alongside the
   * AI Chat composer's), set this so the shortcut only fires while `inputRef`'s element is itself focused, instead
   * of firing whenever some other field merely isn't. Without it, both instances would react to the same keypress
   * when neither has focus.
   */
  requireOwnFocus?: boolean;
}

export interface UseVoiceInputResult {
  state: VoiceState;
  /** Elapsed recording time in whole seconds, for the timer. */
  seconds: number;
  /** Current input level, 0–1, for the waveform. 0 when level metering is unavailable (e.g. no AudioContext). */
  level: number;
  error: string | null;
  /** False when this browser has no MediaRecorder / getUserMedia at all; the caller should hide the mic control. */
  supported: boolean;
  /** Starts a recording from idle/error, or stops (and transcribes) one in progress. What the mic button and the keyboard shortcut both call. */
  toggle: () => void;
  /** Discards the recording in progress without transcribing it. No-op outside "recording"/"requesting". */
  cancel: () => void;
  dismissError: () => void;
}

function pickMimeType(): string | null {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return null;
  return pickMimeTypeFrom(MIME_CANDIDATES, (t) => MediaRecorder.isTypeSupported(t));
}

export function useVoiceInput(opts: UseVoiceInputOptions): UseVoiceInputResult {
  const { onTranscript, inputRef, disabled, maxDurationSeconds, requireOwnFocus } = opts;
  const maxSeconds = maxDurationSeconds ?? 120;

  const [state, setState] = useState<VoiceState>("idle");
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const onTranscriptRef = useRef(onTranscript);
  const disabledRef = useRef(disabled ?? false);
  useEffect(() => {
    onTranscriptRef.current = onTranscript;
    disabledRef.current = disabled ?? false;
  });

  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const mimeRef = useRef<string>("");
  const startedAtRef = useRef(0);
  const secondsTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const levelTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const discardRef = useRef(false);
  const cancelledWhileRequestingRef = useRef(false);

  const supported = typeof window !== "undefined" && typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined" && pickMimeType() !== null;

  /** Stops the timers, the level meter and the mic tracks. Safe to call more than once or when nothing is running. */
  const releaseResources = useCallback(() => {
    if (secondsTimerRef.current) {
      clearInterval(secondsTimerRef.current);
      secondsTimerRef.current = null;
    }
    if (levelTimerRef.current) {
      clearInterval(levelTimerRef.current);
      levelTimerRef.current = null;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    recorderRef.current = null;
    setLevel(0);
  }, []);

  const startLevelMeter = useCallback((stream: MediaStream) => {
    if (typeof AudioContext === "undefined") return;
    try {
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      ctx.createMediaStreamSource(stream).connect(analyser);
      audioCtxRef.current = ctx;
      const data = new Uint8Array(analyser.frequencyBinCount);
      levelTimerRef.current = setInterval(() => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const v of data) {
          const d = (v - 128) / 128;
          sum += d * d;
        }
        setLevel(Math.min(1, Math.sqrt(sum / data.length) * 4));
      }, 80);
    } catch {
      /* no level meter: recording still works */
    }
  }, []);

  const runTranscription = useCallback(() => {
    const blob = new Blob(chunksRef.current, { type: mimeRef.current });
    const elapsedMs = Date.now() - startedAtRef.current;
    chunksRef.current = [];
    if (isRecordingTooShort(elapsedMs, blob.size)) {
      setState("error");
      setError("Recording was too short to transcribe.");
      return;
    }
    setState("processing");
    const controller = new AbortController();
    abortRef.current = controller;
    transcribeAudio(blob, mimeRef.current, elapsedMs, { signal: controller.signal }).then((outcome) => {
      if (abortRef.current !== controller) return; // superseded by a cancel/unmount
      abortRef.current = null;
      if (outcome.ok) {
        onTranscriptRef.current(outcome.text);
        setState("idle");
        setError(null);
      } else if (outcome.code !== "incomplete") {
        setState("error");
        setError(outcome.message);
      } else {
        setState("idle");
      }
    });
  }, []);

  const stopRecorder = useCallback((discard: boolean) => {
    discardRef.current = discard;
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === "inactive") return;
    recorder.stop();
  }, []);

  const start = useCallback(() => {
    if (disabledRef.current || !supported || state === "requesting" || state === "recording" || state === "processing") return;
    setError(null);
    setState("requesting");
    cancelledWhileRequestingRef.current = false;
    navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((stream) => {
        if (cancelledWhileRequestingRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          setState("idle");
          return;
        }
        const mime = pickMimeType();
        if (!mime) {
          stream.getTracks().forEach((t) => t.stop());
          setState("error");
          setError("Voice input is not supported in this browser.");
          return;
        }
        streamRef.current = stream;
        mimeRef.current = mime;
        chunksRef.current = [];
        discardRef.current = false;
        const recorder = new MediaRecorder(stream, { mimeType: mime });
        recorderRef.current = recorder;
        recorder.ondataavailable = (e) => {
          if (e.data.size > 0) chunksRef.current.push(e.data);
        };
        recorder.onstop = () => {
          releaseResources();
          if (discardRef.current) {
            chunksRef.current = [];
            setState("idle");
            setSeconds(0);
            return;
          }
          runTranscription();
          setSeconds(0);
        };
        startedAtRef.current = Date.now();
        recorder.start();
        startLevelMeter(stream);
        setSeconds(0);
        secondsTimerRef.current = setInterval(() => {
          setSeconds((s) => {
            const next = s + 1;
            if (next >= maxSeconds) stopRecorder(false);
            return next;
          });
        }, 1000);
        setState("recording");
      })
      .catch((e: unknown) => {
        if (cancelledWhileRequestingRef.current) {
          setState("idle");
          return;
        }
        setState("error");
        setError(permissionMessage(e));
      });
  }, [state, supported, releaseResources, runTranscription, startLevelMeter, stopRecorder, maxSeconds]);

  const cancel = useCallback(() => {
    if (state === "requesting") {
      cancelledWhileRequestingRef.current = true;
      return;
    }
    if (state === "recording") {
      stopRecorder(true);
      return;
    }
    if (state === "processing" && abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
      setState("idle");
    }
  }, [state, stopRecorder]);

  const toggle = useCallback(() => {
    if (state === "idle" || state === "error") start();
    else if (state === "recording") stopRecorder(false);
    // "requesting" / "processing": a second press is ignored, same as the chat Send button while busy.
  }, [state, start, stopRecorder]);

  const dismissError = useCallback(() => {
    setError(null);
    setState("idle");
  }, []);

  // Release everything on unmount, including a recording or an in-flight upload left running (the user navigated away).
  useEffect(
    () => () => {
      abortRef.current?.abort();
      stopRecorder(true);
      releaseResources();
    },
    [releaseResources, stopRecorder],
  );

  // One keydown listener for the life of the component (never re-added), so Cmd/Ctrl+Shift+V always reaches the
  // latest `toggle` via a ref without needing the listener itself to change.
  const toggleRef = useRef(toggle);
  useEffect(() => {
    toggleRef.current = toggle;
  });
  useEffect(() => {
    const isMac = typeof navigator !== "undefined" && isMacPlatform(navigator.userAgent, navigator.platform);
    const onKeyDown = (e: KeyboardEvent) => {
      if (disabledRef.current) return;
      if (!matchesVoiceShortcut(e, isMac)) return;
      const target = e.target as HTMLElement | null;
      const blocked = requireOwnFocus ? blocksUnlessFocused(target, inputRef?.current) : blocksShortcut(target, inputRef?.current);
      if (blocked) return;
      e.preventDefault();
      toggleRef.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- inputRef is a stable ref object (read fresh on each keydown); requireOwnFocus is static for a given caller.
  }, []);

  return { state, seconds, level, error, supported, toggle, cancel, dismissError };
}
