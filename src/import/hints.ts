/**
 * Recognises hand hints in track, part and voice names ("Piano RH", "Left Hand", "Bass",
 * "Rechterhand", "melody", ...). Used by the MIDI, MusicXML and ABC importers.
 */
import type { Hand } from '../core/types';

const RIGHT_WORDS = new Set([
  'right', 'rh', 'r', 'rhand', 'righthand', 'treble', 'rechts', 'rechter', 'rechterhand', 'rechte', 'melody',
  'melodie', 'melodia', 'lead', 'upper', 'soprano', 'sopraan', 'droite', 'destra', 'md', 'top',
]);
const LEFT_WORDS = new Set([
  'left', 'lh', 'l', 'lhand', 'lefthand', 'bass', 'bas', 'links', 'linker', 'linkerhand', 'linke', 'lower',
  'accompaniment', 'begeleiding', 'gauche', 'sinistra', 'mg', 'ms',
]);
const RIGHT_PREFIXES = ['right', 'rechts', 'rechter', 'treble', 'melod'];
const LEFT_PREFIXES = ['left', 'links', 'linker'];

/** Splits a name into lower-case word tokens, also splitting camelCase ("PianoRH" -> piano, rh). */
export function nameTokens(name: string): string[] {
  return name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9À-ɏ]+/)
    .filter(Boolean);
}

/** 'R' / 'L' when the name clearly indicates a hand, otherwise null (also when it names both). */
export function handHintFromName(name: string | null | undefined): Hand | null {
  if (!name) return null;
  let r = false;
  let l = false;
  for (const t of nameTokens(name)) {
    if (RIGHT_WORDS.has(t) || RIGHT_PREFIXES.some((p) => t.startsWith(p))) r = true;
    if (LEFT_WORDS.has(t) || LEFT_PREFIXES.some((p) => t.startsWith(p))) l = true;
  }
  if (r === l) return null;
  return r ? 'R' : 'L';
}
