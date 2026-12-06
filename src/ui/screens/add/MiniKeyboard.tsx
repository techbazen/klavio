import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isBlack, pitchClass, whiteIndex } from '../../../core/music';
import type { Hand } from '../../../core/types';
import { prettyNote } from './songTools';
import type { Tr } from './strings';

const MIN_WHITE_PX = 44;

/**
 * Touch keyboard built from DOM keys: multi-touch, glissando (slide across keys), lit keys for
 * notes held on any input, hand colour from the split point.
 */
export function MiniKeyboard({
  t,
  octaveShift,
  onOctave,
  lit,
  split,
  onPress,
  onRelease,
}: {
  t: Tr;
  octaveShift: number;
  onOctave: (shift: number) => void;
  /** midi -> hand colour of keys held right now */
  lit: ReadonlyMap<number, Hand>;
  split: number;
  onPress: (midi: number) => void;
  onRelease: (midi: number) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const pointers = useRef(new Map<number, number>());

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    setWidth(Math.floor(el.getBoundingClientRect().width));
    const ro = new ResizeObserver((e) => setWidth(Math.floor(e[0]?.contentRect.width ?? 0)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const whites = Math.max(10, Math.min(29, Math.floor(width / MIN_WHITE_PX) || 15));
  // Computer key A = C4 (+ octave shift); show an octave below it when there is room.
  const low = Math.max(21, 60 + octaveShift * 12 - (whites >= 22 ? 12 : 0));
  const keys = useMemo(() => {
    const out: number[] = [];
    let m = low;
    let w = 0;
    while (w < whites && m <= 108) {
      out.push(m);
      if (!isBlack(m)) w++;
      m++;
    }
    while (out.length && isBlack(out[out.length - 1])) out.pop();
    return out;
  }, [low, whites]);
  const firstWhite = whiteIndex(keys[0] ?? 60);
  const whiteCount = keys.filter((k) => !isBlack(k)).length || 1;

  const releaseRef = useRef(onRelease);
  releaseRef.current = onRelease;
  // Release anything still held when the visible range changes or the keyboard unmounts.
  useEffect(() => {
    const map = pointers.current;
    return () => {
      for (const midi of map.values()) releaseRef.current(midi);
      map.clear();
    };
  }, [low]);

  const midiAt = (x: number, y: number): number | null => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const v = el?.closest<HTMLElement>('[data-midi]')?.dataset.midi;
    return v ? Number(v) : null;
  };

  const down = (e: React.PointerEvent) => {
    const midi = midiAt(e.clientX, e.clientY);
    if (midi == null) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, midi);
    onPress(midi);
  };
  const move = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (prev === undefined) return;
    const midi = midiAt(e.clientX, e.clientY);
    if (midi == null || midi === prev) return;
    onRelease(prev);
    pointers.current.set(e.pointerId, midi);
    onPress(midi);
  };
  const up = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (prev === undefined) return;
    pointers.current.delete(e.pointerId);
    onRelease(prev);
  };

  return (
    <div className="ar-kb-wrap">
      <button
        type="button"
        className="icon-btn ar-kb-oct"
        onClick={() => onOctave(octaveShift - 1)}
        disabled={octaveShift <= -3}
        aria-label={t('octaveDown')}
      >
        <ChevronLeft size={22} aria-hidden="true" />
      </button>
      <div
        ref={wrapRef}
        className="ar-kb"
        role="group"
        aria-label={t('keyboardLabel')}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onLostPointerCapture={up}
        onContextMenu={(e) => e.preventDefault()}
      >
        {keys.map((m) => {
          const black = isBlack(m);
          const hand = lit.get(m);
          const style: React.CSSProperties = black
            ? { left: `${((whiteIndex(m) - firstWhite) / whiteCount) * 100}%`, width: `${(0.62 / whiteCount) * 100}%` }
            : { left: `${((whiteIndex(m) - firstWhite) / whiteCount) * 100}%`, width: `${(1 / whiteCount) * 100}%` };
          return (
            <span
              key={m}
              data-midi={m}
              className={`ar-key ${black ? 'black' : 'white'} ${hand ? `lit ${hand === 'L' ? 'left' : 'right'}` : ''} ${m < split ? 'lh-zone' : ''}`}
              style={black ? { ...style, transform: 'translateX(-50%)' } : style}
              aria-hidden="true"
            >
              {!black && pitchClass(m) === 0 && <span className="ar-key-label">{prettyNote(m)}</span>}
            </span>
          );
        })}
      </div>
      <button
        type="button"
        className="icon-btn ar-kb-oct"
        onClick={() => onOctave(octaveShift + 1)}
        disabled={octaveShift >= 2}
        aria-label={t('octaveUp')}
      >
        <ChevronRight size={22} aria-hidden="true" />
      </button>
    </div>
  );
}
