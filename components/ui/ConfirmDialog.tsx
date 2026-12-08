"use client";
import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface Props {
  title: string;
  description: string;
  confirmLabel: string;
  /** Defaults to "Cancel". Name the safe choice when "Cancel" would be ambiguous, e.g. "Keep editing". */
  cancelLabel?: string;
  /** "danger" (default) is red, for destructive actions; "primary" is for actions that lose nothing. */
  variant?: "danger" | "primary";
  /** Extra content under the description, such as the records involved. */
  children?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Modal confirmation. Focus starts on Cancel so Enter never destroys data by accident. */
export default function ConfirmDialog({ title, description, confirmLabel, cancelLabel = "Cancel", variant = "danger", children, onConfirm, onCancel }: Props) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Callers pass a fresh onCancel each render; a ref stops the effect below re-running and resetting focus.
  const onCancelRef = useRef(onCancel);
  useEffect(() => {
    onCancelRef.current = onCancel;
  });

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancelRef.current();
      if (e.key === "Tab") {
        // Keep focus inside the two buttons.
        const buttons = document.querySelectorAll<HTMLElement>("[data-confirm-dialog] button");
        const first = buttons[0], last = buttons[buttons.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      previous?.focus?.();
    };
  }, []);

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div
        data-confirm-dialog
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-desc"
        className="max-h-[calc(100dvh-2rem)] w-full max-w-sm overflow-y-auto rounded-lg border border-line bg-elevated p-5 shadow-lg"
      >
        <h2 id="confirm-title" className="text-sm font-semibold text-fg">{title}</h2>
        <p id="confirm-desc" className="mt-2 text-[13px] leading-relaxed text-muted">{description}</p>
        {children}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button ref={cancelRef} type="button" onClick={onCancel} className="h-8 rounded-md border border-line px-3 text-xs font-medium text-fg transition-colors hover:bg-surface">
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`h-8 rounded-md border px-3 text-xs font-medium transition-colors ${
              variant === "danger" ? "border-red-400/40 bg-red-400/10 text-red-200 hover:bg-red-400/20" : "border-accent/50 bg-accent-soft text-fg hover:bg-accent/25"
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
