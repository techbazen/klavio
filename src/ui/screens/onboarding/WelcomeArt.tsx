import { useEffect, useRef } from 'react';

/** White-key index (C3 = 0 .. B4 = 13), start beat, length in beats, hand. */
const NOTES: [number, number, number, 'L' | 'R'][] = [
  // right hand: Ode an die Freude (public domain)
  [9, 0, 1, 'R'], [9, 1, 1, 'R'], [10, 2, 1, 'R'], [11, 3, 1, 'R'],
  [11, 4, 1, 'R'], [10, 5, 1, 'R'], [9, 6, 1, 'R'], [8, 7, 1, 'R'],
  [7, 8, 1, 'R'], [7, 9, 1, 'R'], [8, 10, 1, 'R'], [9, 11, 1, 'R'],
  [9, 12, 1.5, 'R'], [8, 13.5, 0.5, 'R'], [8, 14, 2, 'R'],
  // left hand: C / G
  [0, 0, 3.8, 'L'], [4, 4, 3.8, 'L'], [0, 8, 3.8, 'L'], [4, 12, 3.8, 'L'],
];
const PERIOD = 16;
const BPS = 100 / 60;
const W = 420;
const H = 340;
const HIT = 250;
const PX_PER_BEAT = 50;
const KEYS = 14;
const KW = W / KEYS;

/**
 * The welcome illustration: the app's own "lit stage" in miniature — notes fall in hand colours
 * and the keys light up as they land. Driven by requestAnimationFrame (no React re-renders);
 * shows a still frame when motion is reduced.
 */
export function WelcomeArt({ left, right, still, label }: { left: string; right: string; still: boolean; label: string }) {
  const blockRefs = useRef<(SVGRectElement | null)[]>([]);
  const keyRefs = useRef<(SVGRectElement | null)[]>([]);

  useEffect(() => {
    const draw = (beat: number) => {
      const litKeys = new Map<number, string>();
      NOTES.forEach(([key, start, len, hand], i) => {
        const el = blockRefs.current[i];
        if (!el) return;
        // nearest occurrence of this note in the looping timeline
        let s = start;
        while (s + len < beat) s += PERIOD;
        const bottom = HIT - (s - beat) * PX_PER_BEAT;
        const top = bottom - (len - 0.14) * PX_PER_BEAT;
        const y0 = Math.max(-20, top);
        const y1 = Math.min(HIT, bottom);
        if (y1 <= y0 || y1 < 0) {
          el.setAttribute('height', '0');
        } else {
          el.setAttribute('y', y0.toFixed(1));
          el.setAttribute('height', (y1 - y0).toFixed(1));
        }
        if (beat >= s && beat < s + len - 0.14) litKeys.set(key, hand === 'L' ? left : right);
      });
      keyRefs.current.forEach((k, i) => {
        if (!k) return;
        const c = litKeys.get(i);
        k.style.fill = c ?? '';
        k.style.filter = c ? `drop-shadow(0 0 10px ${c})` : '';
      });
    };
    if (still) {
      draw(2.4);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      draw((((now - t0) / 1000) * BPS) % PERIOD);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [left, right, still]);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="ob-art" role="img" aria-label={label}>
      <defs>
        <linearGradient id="ob-stage" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#221e2a" />
          <stop offset="1" stopColor="#15121b" />
        </linearGradient>
        <radialGradient id="ob-glow" cx="0.5" cy="1" r="0.8">
          <stop offset="0" stopColor="#c0283f" stopOpacity="0.35" />
          <stop offset="1" stopColor="#c0283f" stopOpacity="0" />
        </radialGradient>
        <clipPath id="ob-clip">
          <rect x={0} y={0} width={W} height={H} rx={26} />
        </clipPath>
      </defs>
      <g clipPath="url(#ob-clip)">
        <rect x={0} y={0} width={W} height={H} fill="url(#ob-stage)" />
        <rect x={0} y={HIT - 120} width={W} height={140} fill="url(#ob-glow)" />
        {Array.from({ length: KEYS + 1 }, (_, i) =>
          i % 7 === 0 ? <line key={i} x1={i * KW} x2={i * KW} y1={0} y2={HIT} stroke="rgba(255,255,255,0.07)" /> : null,
        )}
        {NOTES.map(([key, , , hand], i) => (
          <rect
            key={i}
            ref={(el) => {
              blockRefs.current[i] = el;
            }}
            x={key * KW + 4}
            y={0}
            width={KW - 8}
            height={0}
            rx={6}
            fill={hand === 'L' ? left : right}
          />
        ))}
        <rect x={0} y={HIT} width={W} height={7} fill="#8f1a2d" />
        {Array.from({ length: KEYS }, (_, i) => (
          <rect
            key={i}
            ref={(el) => {
              keyRefs.current[i] = el;
            }}
            x={i * KW + 1}
            y={HIT + 7}
            width={KW - 2}
            height={H - HIT - 7}
            rx={4}
            className="ob-art-key"
          />
        ))}
        {Array.from({ length: KEYS - 1 }, (_, i) =>
          i % 7 === 2 || i % 7 === 6 ? null : (
            <rect key={`b${i}`} x={(i + 1) * KW - KW * 0.3} y={HIT + 7} width={KW * 0.6} height={(H - HIT) * 0.56} rx={3} fill="#15121b" />
          ),
        )}
      </g>
    </svg>
  );
}
