/** Klavio mark: a lit key on a tiny keyboard — the moment of playing the right note. */
export function Logo({ size = 44, withText = false }: { size?: number; withText?: boolean }) {
  return (
    <span className="row" style={{ gap: 10 }} aria-label="Klavio">
      <svg width={size} height={size} viewBox="0 0 64 64" role="img" aria-hidden="true">
        <defs>
          <linearGradient id="kl-lit" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#7CF0B0" />
            <stop offset="1" stopColor="#2ED47A" />
          </linearGradient>
        </defs>
        <rect width="64" height="64" rx="16" fill="#C0283F" />
        <rect x="9" y="14" width="46" height="38" rx="5" fill="#15121B" />
        <rect x="12" y="17" width="12" height="32" rx="3" fill="#F7F2E7" />
        <rect x="26" y="17" width="12" height="32" rx="3" fill="url(#kl-lit)" />
        <rect x="40" y="17" width="12" height="32" rx="3" fill="#F7F2E7" />
        <rect x="20.5" y="17" width="8" height="19" rx="2" fill="#15121B" />
        <rect x="35.5" y="17" width="8" height="19" rx="2" fill="#15121B" />
        <circle cx="32" cy="9" r="3" fill="#E3A821" />
      </svg>
      {withText && <span style={{ fontWeight: 750, fontSize: size * 0.5, letterSpacing: '-0.02em' }}>Klavio</span>}
    </span>
  );
}
