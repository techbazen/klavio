import { isBlack, whiteIndex } from '../core/music';

export interface KeyRect {
  midi: number;
  black: boolean;
  x: number;
  w: number;
  /** Height as a fraction of the keyboard height. */
  hFrac: number;
}

export interface KeyboardLayout {
  low: number;
  high: number;
  x: number;
  width: number;
  whiteW: number;
  blackW: number;
  keys: KeyRect[];
  /** Index by midi -> KeyRect */
  byMidi: Map<number, KeyRect>;
}

/** Black key horizontal offsets (fraction of black key width) for a realistic layout. */
const BLACK_OFFSET: Record<number, number> = { 1: -0.12, 3: 0.12, 6: -0.14, 8: 0, 10: 0.14 };

/**
 * Lay out keys from low..high (inclusive) in [x, x+width]. Range ends are snapped to white
 * keys so the keyboard never starts or ends with half a black key.
 */
export function layoutKeyboard(lowIn: number, highIn: number, x: number, width: number): KeyboardLayout {
  let low = lowIn;
  let high = highIn;
  if (isBlack(low)) low--;
  if (isBlack(high)) high++;
  const whites = whiteIndex(high) - whiteIndex(low) + 1;
  const whiteW = width / whites;
  const blackW = whiteW * 0.6;
  const keys: KeyRect[] = [];
  const byMidi = new Map<number, KeyRect>();
  const w0 = whiteIndex(low);
  for (let m = low; m <= high; m++) {
    let k: KeyRect;
    if (!isBlack(m)) {
      const i = whiteIndex(m) - w0;
      k = { midi: m, black: false, x: x + i * whiteW, w: whiteW, hFrac: 1 };
    } else {
      // boundary between the white key below and above
      const boundary = x + (whiteIndex(m) - w0) * whiteW;
      const off = BLACK_OFFSET[m % 12] ?? 0;
      k = { midi: m, black: true, x: boundary - blackW / 2 + off * blackW, w: blackW, hFrac: 0.63 };
    }
    keys.push(k);
    byMidi.set(m, k);
  }
  return { low, high, x, width, whiteW, blackW, keys, byMidi };
}

/** Hit test in keyboard-local coordinates. y in [0, keyboardHeight]. */
export function keyAt(layout: KeyboardLayout, px: number, py: number, keyboardHeight: number): number | null {
  if (px < layout.x || px > layout.x + layout.width || py < 0 || py > keyboardHeight) return null;
  // black keys first (they are on top)
  for (const k of layout.keys) {
    if (k.black && px >= k.x && px <= k.x + k.w && py <= k.hFrac * keyboardHeight) return k.midi;
  }
  for (const k of layout.keys) {
    if (!k.black && px >= k.x && px < k.x + k.w) return k.midi;
  }
  return null;
}

/** Horizontal lane (for falling notes) of a key: slightly narrower than the key itself. */
export function laneOf(layout: KeyboardLayout, midi: number): { x: number; w: number } | null {
  const k = layout.byMidi.get(midi);
  if (!k) return null;
  const inset = k.black ? k.w * 0.04 : k.w * 0.09;
  return { x: k.x + inset, w: k.w - inset * 2 };
}
