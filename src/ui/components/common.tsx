import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Song } from '../../core/types';
import { useAppStore } from '../appStore';

export function Stars({ value, size = 18, max = 3 }: { value: number; size?: number; max?: number }) {
  return (
    <span className="stars" aria-label={`${value} / ${max}`}>
      {Array.from({ length: max }, (_, i) => (
        <svg key={i} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M12 2.6l2.83 5.9 6.47.79-4.77 4.47 1.22 6.42L12 17.02 6.25 20.18l1.22-6.42L2.7 9.29l6.47-.79z"
            fill={i < value ? 'var(--brass)' : 'var(--line)'}
            stroke={i < value ? 'var(--brass-deep)' : 'var(--line-2)'}
            strokeWidth="1"
            strokeLinejoin="round"
          />
        </svg>
      ))}
    </span>
  );
}

export function ProgressRing({ value, size = 44, stroke = 5, color = 'var(--right-deep)', children }: { value: number; size?: number; stroke?: number; color?: string; children?: ReactNode }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, value));
  return (
    <span style={{ position: 'relative', width: size, height: size, display: 'inline-grid', placeItems: 'center', flex: 'none' }}>
      <svg width={size} height={size} style={{ position: 'absolute', inset: 0, transform: 'rotate(-90deg)' }} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line)" strokeWidth={stroke} />
        {/* a round line cap on a zero-length dash would still paint a dot: draw nothing at 0 */}
        {v > 0 && <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${c * v} ${c}`} />}
      </svg>
      <span style={{ position: 'relative', fontSize: Math.max(10, size * 0.26), fontWeight: 700 }} className="num">
        {children}
      </span>
    </span>
  );
}

const coverCache = new Map<string, string>();

/**
 * Generated cover art: the song's own piano roll ("fingerprint") on a gradient in its hue.
 * Rendered once to a canvas and cached as a data URL.
 */
export function coverDataUrl(song: Song, w = 440, h = 300): string {
  const key = `${song.id}:${song.updatedAt}:${w}x${h}`;
  const hit = coverCache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) return '';
  const hue = song.coverHue ?? 210;
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, `hsl(${hue} 62% 26%)`);
  g.addColorStop(1, `hsl(${(hue + 48) % 360} 58% 14%)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  // soft light
  const rg = ctx.createRadialGradient(w * 0.8, h * 0.1, 10, w * 0.8, h * 0.1, w * 0.9);
  rg.addColorStop(0, `hsla(${(hue + 20) % 360} 90% 70% / 0.35)`);
  rg.addColorStop(1, 'hsla(0 0% 0% / 0)');
  ctx.fillStyle = rg;
  ctx.fillRect(0, 0, w, h);
  const notes = song.notes;
  if (notes.length) {
    // show up to the first ~32 bars so dense pieces stay legible
    const span = Math.min(song.lengthBeats || 1, 128);
    let lo = 127;
    let hi = 0;
    for (const n of notes) {
      if (n.start > span) break;
      lo = Math.min(lo, n.midi);
      hi = Math.max(hi, n.midi);
    }
    lo -= 2;
    hi += 2;
    const padX = w * 0.06;
    const top = h * 0.14;
    const bottom = h * 0.86;
    const rowH = (bottom - top) / Math.max(12, hi - lo);
    for (const n of notes) {
      if (n.start > span) break;
      const x = padX + (n.start / span) * (w - padX * 2);
      const ww = Math.max(2.5, (n.dur / span) * (w - padX * 2) - 1);
      const y = bottom - (n.midi - lo) * rowH;
      ctx.fillStyle = n.hand === 'L' ? 'rgba(125,178,255,0.85)' : 'rgba(110,240,170,0.9)';
      const hh = Math.max(2.5, rowH * 0.8);
      ctx.beginPath();
      const rr = Math.min(hh / 2, 3);
      ctx.moveTo(x + rr, y);
      ctx.arcTo(x + ww, y, x + ww, y + hh, rr);
      ctx.arcTo(x + ww, y + hh, x, y + hh, rr);
      ctx.arcTo(x, y + hh, x, y, rr);
      ctx.arcTo(x, y, x + ww, y, rr);
      ctx.fill();
    }
  }
  // keyboard edge at the bottom
  const keyH = h * 0.07;
  ctx.fillStyle = 'rgba(247,242,231,0.92)';
  ctx.fillRect(0, h - keyH, w, keyH);
  ctx.fillStyle = 'rgba(21,18,27,0.9)';
  const kw = w / 21;
  for (let i = 0; i < 21; i++) {
    const pc = i % 7;
    if (pc === 2 || pc === 6) continue;
    ctx.fillRect(i * kw + kw * 0.68, h - keyH, kw * 0.6, keyH * 0.62);
  }
  ctx.fillStyle = 'rgba(122,31,43,1)';
  ctx.fillRect(0, h - keyH - 3, w, 3);
  const url = c.toDataURL('image/jpeg', 0.86);
  coverCache.set(key, url);
  return url;
}

export function Cover({ song, w = 440, h = 300, style, className }: { song: Song; w?: number; h?: number; style?: React.CSSProperties; className?: string }) {
  const [url, setUrl] = useState<string>('');
  useEffect(() => {
    let alive = true;
    // defer to keep scrolling smooth when many covers mount
    const id = requestAnimationFrame(() => alive && setUrl(coverDataUrl(song, w, h)));
    return () => {
      alive = false;
      cancelAnimationFrame(id);
    };
  }, [song, w, h]);
  return (
    <div className={className} style={{ aspectRatio: `${w} / ${h}`, background: `hsl(${song.coverHue} 50% 22%)`, overflow: 'hidden', ...style }}>
      {url && <img src={url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} draggable={false} />}
    </div>
  );
}

export function DifficultyDots({ value }: { value: number }) {
  // 1..10 mapped to 5 dots
  const filled = Math.max(1, Math.min(5, Math.round(value / 2)));
  const en = useAppStore((s) => s.settings.language) === 'en';
  return (
    <span className="row" style={{ gap: 3 }} role="img" aria-label={`${en ? 'Difficulty' : 'Moeilijkheid'} ${value}/10`}>
      {Array.from({ length: 5 }, (_, i) => (
        <span key={i} style={{ width: 7, height: 7, borderRadius: 4, background: i < filled ? 'var(--felt)' : 'var(--line-2)' }} />
      ))}
    </span>
  );
}

export function Modal({ children, onClose, dark, labelledBy }: { children: ReactNode; onClose?: () => void; dark?: boolean; labelledBy?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose?.();
    window.addEventListener('keydown', onKey);
    ref.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="scrim" onPointerDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={`modal ${dark ? 'dark' : ''}`} role="dialog" aria-modal="true" aria-labelledby={labelledBy} tabIndex={-1} ref={ref}>
        {children}
      </div>
    </div>
  );
}

export function Toasts() {
  const toasts = useAppStore((s) => s.toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind === 'err' ? 'err' : ''}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" className="toggle" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} />;
}

export function Segmented<T extends string>({ value, options, onChange, dark }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; dark?: boolean }) {
  return (
    <div className={`seg ${dark ? 'dark' : ''}`} role="group">
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** "m:ss" (rounded to whole seconds first, so 59.7 s is "1:00", never "0:60"). */
export function formatDuration(sec: number): string {
  const total = Number.isFinite(sec) ? Math.max(0, Math.round(sec)) : 0;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
