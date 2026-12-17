/** Scholara's logo mark: a graduation cap, reduced to flat geometry. Uses currentColor so it drops in like any lucide icon. */
export default function ScholaraMark({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} className={className} aria-hidden="true">
      <rect fill="currentColor" x="23" y="29" width="18" height="18" rx="2" />
      <polygon fill="currentColor" points="32,13 53,28 32,37 11,28" />
      <path fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" d="M32 14 L49 39" />
      <circle fill="currentColor" cx="50" cy="42" r="4.5" />
    </svg>
  );
}
