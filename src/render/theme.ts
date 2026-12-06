/**
 * Visual language of the player "stage".
 * IDEA: the inside of a grand piano at night — ebony lacquer, ivory keys, the burgundy
 * key-slip felt strip, brass accents for rewards. Note colours follow the Synthesia /
 * YouTube-tutorial convention most learners already know: left hand blue, right hand green.
 * Correctness is shown with light (glow, sparks), never with an extra green.
 */
export interface StageTheme {
  bgTop: string;
  bgBottom: string;
  lane: string;
  laneC: string;
  beatLine: string;
  barLine: string;
  barLabel: string;
  nowLine: string;
  felt: string;
  feltHighlight: string;
  white: string;
  whiteShade: string;
  whitePressedShadow: string;
  black: string;
  blackTop: string;
  keyBorder: string;
  left: string;
  right: string;
  leftDeep: string;
  rightDeep: string;
  hint: string;
  wrong: string;
  missed: string;
  heard: string;
  paper: string;
  ink: string;
  inkSoft: string;
  textOnNote: string;
}

export const THEME: StageTheme = {
  bgTop: '#08070C',
  bgBottom: '#17131F',
  lane: 'rgba(255,255,255,0.035)',
  laneC: 'rgba(255,255,255,0.09)',
  beatLine: 'rgba(255,255,255,0.045)',
  barLine: 'rgba(255,255,255,0.12)',
  barLabel: 'rgba(255,255,255,0.32)',
  nowLine: '#FFE9B8',
  felt: '#7A1F2B',
  feltHighlight: '#A83244',
  white: '#F7F2E7',
  whiteShade: '#D9D1C0',
  whitePressedShadow: '#BDB3A0',
  black: '#121016',
  blackTop: '#2B2733',
  keyBorder: '#8E8574',
  left: '#3D8BFF',
  right: '#2ED47A',
  leftDeep: '#1D5FCC',
  rightDeep: '#14985A',
  hint: '#FFC53D',
  wrong: '#FF4D4F',
  missed: '#6B7280',
  heard: 'rgba(255,255,255,0.38)',
  paper: '#FBF8F1',
  ink: '#1A1720',
  inkSoft: '#6C6577',
  textOnNote: '#08131F',
};

/** Colour-blind friendly alternative (Okabe-Ito blue / orange). */
export const CB_HANDS = { left: '#0072B2', right: '#E69F00', leftDeep: '#00507E', rightDeep: '#A87400' };

export function withAlpha(hex: string, a: number): string {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

export function mix(hexA: string, hexB: string, t: number): string {
  const pa = parseInt(hexA.slice(1), 16);
  const pb = parseInt(hexB.slice(1), 16);
  const r = Math.round(((pa >> 16) & 255) * (1 - t) + ((pb >> 16) & 255) * t);
  const g = Math.round(((pa >> 8) & 255) * (1 - t) + ((pb >> 8) & 255) * t);
  const b = Math.round((pa & 255) * (1 - t) + (pb & 255) * t);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}
