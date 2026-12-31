/**
 * Grace brand mark: a deep-ink tile holding a jade "G" arc. Pure inline SVG so
 * the app stays fully offline-friendly.
 */
export function BrandMark({ size = 36 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      className="brand-mark"
      aria-hidden="true"
      focusable="false"
    >
      <rect width="40" height="40" rx="11" fill="#0e1b26" />
      <path
        d="M26.72 13.28A9.5 9.5 0 1 0 29.5 20L21.5 20"
        fill="none"
        stroke="#38d6b2"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The Grace wordmark used in the dashboard top bar. */
export function BrandWordmark({ className = '' }: { className?: string }) {
  return <span className={`wordmark ${className}`.trim()}>Grace</span>;
}
