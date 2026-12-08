import type { ButtonHTMLAttributes, ReactNode } from "react";

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  /** Tooltip text, e.g. "Bold (⌘B)". Defaults to the label. */
  hint?: string;
  active?: boolean;
  children: ReactNode;
}

export default function IconButton({ label, hint, active, className = "", children, ...rest }: Props) {
  return (
    <button
      type="button"
      aria-label={label}
      title={hint ?? label}
      aria-pressed={active}
      {...rest}
      className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors disabled:opacity-35 disabled:pointer-events-none ${
        active ? "bg-accent-soft text-accent ring-1 ring-inset ring-accent/40" : "text-muted hover:bg-elevated hover:text-fg"
      } ${className}`}
    >
      {children}
    </button>
  );
}
