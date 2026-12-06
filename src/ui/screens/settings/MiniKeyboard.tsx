import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { isBlack, MIDI_MAX, MIDI_MIN } from '../../../core/music';
import './shared.css';

/** Width of an element, kept up to date with a ResizeObserver. */
export function useElementWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (typeof w === 'number') setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

export interface KeyRange {
  low: number;
  high: number;
}

/**
 * Pick a keyboard range (starting on a C) that fits `width` with white keys of at least
 * `minWhite` px, keeping `focus` visible. Reuses `prev` when it still fits, so the keyboard
 * doesn't jump around while you play.
 */
export function rangeForWidth(width: number, minWhite: number, focus: number | null, prev?: KeyRange | null): KeyRange {
  const maxWhites = Math.max(8, Math.floor(width / minWhite));
  if (maxWhites >= 52) return { low: MIDI_MIN, high: MIDI_MAX };
  const oct = Math.max(1, Math.min(7, Math.floor((maxWhites - 1) / 7)));
  const fits = (r: KeyRange) => focus == null || (focus >= r.low && focus <= r.high);
  if (prev && prev.high - prev.low === 12 * oct && fits(prev)) return prev;
  let low = 12 * (5 - Math.floor(oct / 2)); // C(4 - oct/2)
  if (focus != null) {
    while (focus < low && low - 12 >= 24) low -= 12;
    while (focus > low + 12 * oct && low + 12 * (oct + 1) <= MIDI_MAX) low += 12;
    if (focus < low) low = MIDI_MIN;
  }
  return { low, high: Math.min(MIDI_MAX, low + 12 * oct) };
}

export interface MiniKeyboardProps {
  low: number;
  high: number;
  height?: number;
  /** Keys to light up: midi -> fill colour. */
  lit?: ReadonlyMap<number, string>;
  /** Keys that gently pulse (targets). */
  pulse?: ReadonlySet<number>;
  /** Label for a white key (or null). */
  label?: (midi: number) => string | null;
  /** Makes the keys playable (touch / mouse). */
  onKeyDown?: (midi: number) => void;
  onKeyUp?: (midi: number) => void;
  ariaLabel: string;
  width: number;
}

/** A small, crisp piano keyboard drawn in pixel space for the given width. */
export function MiniKeyboard({ low, high, height = 120, lit, pulse, label, onKeyDown, onKeyUp, ariaLabel, width }: MiniKeyboardProps) {
  const pointers = useRef(new Map<number, number>());
  const keys = useMemo(() => {
    const whites: number[] = [];
    const blacks: { midi: number; afterWhite: number }[] = [];
    for (let m = low; m <= high; m++) {
      if (isBlack(m)) {
        if (whites.length > 0 && m < high) blacks.push({ midi: m, afterWhite: whites.length - 1 });
      } else whites.push(m);
    }
    return { whites, blacks };
  }, [low, high]);

  const W = Math.max(1, width);
  const H = height;
  const ww = W / Math.max(1, keys.whites.length);
  const bw = ww * 0.6;
  const bh = H * 0.6;
  const top = 4;
  const interactive = !!onKeyDown;

  const down = (midi: number) => (e: ReactPointerEvent<SVGRectElement>) => {
    if (!onKeyDown) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* capture is best effort */
    }
    pointers.current.set(e.pointerId, midi);
    onKeyDown(midi);
  };
  const up = (e: ReactPointerEvent<SVGRectElement>) => {
    const midi = pointers.current.get(e.pointerId);
    if (midi === undefined) return;
    pointers.current.delete(e.pointerId);
    onKeyUp?.(midi);
  };
  const upRef = useRef(onKeyUp);
  useEffect(() => {
    upRef.current = onKeyUp;
  });
  useEffect(() => {
    const held = pointers.current;
    return () => {
      // release keys still held when the keyboard unmounts
      for (const midi of held.values()) upRef.current?.(midi);
      held.clear();
    };
  }, []);

  const fontSize = Math.max(9, Math.min(13, ww * 0.42));
  const handlers = (midi: number) =>
    interactive ? { onPointerDown: down(midi), onPointerUp: up, onPointerCancel: up, onLostPointerCapture: up } : {};

  return (
    <svg
      className={`mk ${interactive ? 'mk-play' : ''}`}
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={ariaLabel}
    >
      <rect x={0} y={0} width={W} height={top} fill="var(--felt-deep)" />
      {keys.whites.map((m, i) => {
        const fill = lit?.get(m);
        const text = label?.(m);
        return (
          <g key={m}>
            <rect
              x={i * ww + 0.5}
              y={top}
              width={ww - 1}
              height={H - top - 1}
              rx={Math.min(5, ww * 0.18)}
              className={`mk-white ${fill ? 'lit' : ''}`}
              style={fill ? { fill, filter: `drop-shadow(0 0 8px ${fill})` } : undefined}
              {...handlers(m)}
            />
            {pulse?.has(m) && !fill && (
              <rect x={i * ww + 2} y={top + 2} width={ww - 4} height={H - top - 5} rx={Math.min(4, ww * 0.16)} className="mk-pulse" />
            )}
            {text && ww >= 13 && (
              <text x={i * ww + ww / 2} y={H - 9} textAnchor="middle" fontSize={fontSize} className={`mk-label ${fill ? 'on' : ''}`}>
                {text}
              </text>
            )}
          </g>
        );
      })}
      {keys.blacks.map(({ midi, afterWhite }) => {
        const fill = lit?.get(midi);
        const x = (afterWhite + 1) * ww - bw / 2;
        return (
          <g key={midi}>
            <rect
              x={x}
              y={top}
              width={bw}
              height={bh}
              rx={Math.min(3, bw * 0.2)}
              className={`mk-black ${fill ? 'lit' : ''}`}
              style={fill ? { fill, filter: `drop-shadow(0 0 6px ${fill})` } : undefined}
              {...handlers(midi)}
            />
            {pulse?.has(midi) && !fill && <rect x={x + 2} y={top + 2} width={bw - 4} height={bh - 4} rx={2} className="mk-pulse" />}
          </g>
        );
      })}
    </svg>
  );
}

/** MiniKeyboard that sizes itself to its container and follows the last played note. */
export function AutoKeyboard({
  focus,
  minWhite = 18,
  height = 120,
  fixed,
  ...rest
}: Omit<MiniKeyboardProps, 'low' | 'high' | 'width'> & { focus: number | null; minWhite?: number; fixed?: KeyRange }) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [range, setRange] = useState<KeyRange | null>(null);
  const next = fixed ?? (width > 0 ? rangeForWidth(width, minWhite, focus, range) : null);
  useEffect(() => {
    if (!next) return;
    if (!range || range.low !== next.low || range.high !== next.high) setRange(next);
  }, [next, range]);
  return (
    <div ref={ref} className="mk-wrap" style={{ height }}>
      {next && width > 0 && <MiniKeyboard {...rest} low={next.low} high={next.high} width={width} height={height} />}
    </div>
  );
}
