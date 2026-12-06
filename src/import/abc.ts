/**
 * ABC notation importer: a careful subset of ABC 2.1.
 *
 * Header: X T C M L Q K V (plus O S N Z B kept as notes text). Body: notes with octave marks
 * and accidentals (bar-scoped, per pitch and octave, as in the standard), lengths, rests
 * (z x Z X), chords, broken rhythm, ties, tuplets, bar lines with repeats and 1st/2nd endings
 * (expanded into playback order), voices (V: lines and inline [V:]), inline fields
 * ([K:] [M:] [L:] [Q:]), decorations (dynamics and !1!..!5! fingering are used), grace notes,
 * chord symbols, annotations and lyrics (skipped), comments, directives and line continuation.
 * Only the first tune of a multi-tune file is imported.
 */
import type { SongDraft } from '../core/contracts';
import type { Hand } from '../core/types';
import { ImportErrors, isImportError } from './errors';
import { handHintFromName } from './hints';
import { parseEndingNumbers } from './repeats';
import { emptyMeasure, linearizeScore, type ScoreMeasure, type ScoreVoice } from './score';
import { DEFAULT_VELOCITY, dynamicToVelocity, isPlaceholderTitle, mean, normalizeNotes, roundBeat, titleFromFileName } from './util';

// ------------------------------------------------------------------ tokens

interface AbcPitch {
  /** Explicit accidental in semitones, null when none is written. */
  acc: number | null;
  /** Upper-case letter A..G. */
  letter: string;
  /** Written octave (scientific): C = 4, c = 5, with ' and , applied. */
  octave: number;
  /** Own length multiplier (in units of L). */
  len: number;
  tie: boolean;
  finger?: number;
}

type Item =
  | { t: 'notes'; pitches: AbcPitch[]; len: number; decos: string[] }
  | { t: 'rest'; len: number; decos: string[] }
  | { t: 'mrest'; bars: number }
  | { t: 'bar'; left: number; right: number; thick: boolean; ending: number[] | null }
  | { t: 'ending'; nums: number[] }
  | { t: 'broken'; dir: 1 | -1; n: number }
  | { t: 'tuplet'; p: number; q: number | null; r: number | null }
  | { t: 'field'; name: string; value: string }
  | { t: 'overlay' };

const LETTER_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ACC_VALUE: Record<string, number> = { '^^': 2, '^': 1, '=': 0, _: -1, __: -2 };

const RE_NOTE = /(\^\^|\^|__|_|=)?([A-Ga-g])([',]*)(\d*)(\/*)(\d*)/y;
const RE_REST = /([zx])(\d*)(\/*)(\d*)/y;
const RE_MREST = /([ZX])(\d*)/y;
const RE_TUPLET = /\((\d+)(?::(\d*))?(?::(\d*))?/y;
const RE_ENDING_NUMS = /\d+(?:\s*[,-]\s*\d+)*/y;
const RE_SPACER = /y\d*/y;

function lengthOf(numStr: string, slashes: string, denStr: string): number {
  const n = numStr ? parseInt(numStr, 10) : 1;
  if (!slashes) return n;
  if (denStr) return n / parseInt(denStr, 10) / Math.pow(2, slashes.length - 1);
  return n / Math.pow(2, slashes.length);
}

function octaveOf(letter: string, marks: string): number {
  let o = letter === letter.toUpperCase() ? 4 : 5;
  for (const ch of marks) o += ch === "'" ? 1 : -1;
  return o;
}

interface ScanState {
  /** Decorations waiting for the next note, chord or rest. */
  decos: string[];
}

function sticky(re: RegExp, s: string, i: number): RegExpExecArray | null {
  re.lastIndex = i;
  return re.exec(s);
}

/** Scans a bar line starting at i. Returns null when the characters do not form a bar line. */
function scanBar(s: string, i: number): { item: Item; next: number } | null {
  let j = i;
  if (s[j] === '.' && s[j + 1] === '|') j++; // dotted bar
  let left = 0;
  while (s[j] === ':') {
    left++;
    j++;
  }
  let body = '';
  while (j < s.length) {
    const c = s[j];
    if (c === '|') body += c;
    else if (c === '[' && s[j + 1] === '|') body += c;
    else if (c === ']' && body.endsWith('|')) body += c;
    else break;
    j++;
  }
  let right = 0;
  while (s[j] === ':') {
    right++;
    j++;
  }
  if (!body) {
    // "::" is shorthand for ":|:"; a lone ':' is not a bar line.
    if (left >= 2) return { item: { t: 'bar', left: 1, right: 1, thick: false, ending: null }, next: j };
    return null;
  }
  let ending: number[] | null = null;
  if (/\d/.test(s[j] ?? '')) {
    const m = sticky(RE_ENDING_NUMS, s, j);
    if (m) {
      ending = parseEndingNumbers(m[0]);
      j += m[0].length;
    }
  }
  const thick = body.length >= 2;
  return { item: { t: 'bar', left, right, thick, ending }, next: j };
}

function takeFinger(decos: string[]): number | undefined {
  const f = decos.find((d) => /^[1-5]$/.test(d));
  return f ? parseInt(f, 10) : undefined;
}

/** Tokenises one line of music into items (appended to `out`). */
function scanMusic(s: string, out: Item[], st: ScanState): void {
  const n = s.length;
  let i = 0;
  const lastNotes = (): Extract<Item, { t: 'notes' }> | null => {
    for (let k = out.length - 1; k >= 0; k--) {
      const it = out[k];
      if (it.t === 'notes') return it;
      if (it.t !== 'broken') return null;
    }
    return null;
  };

  while (i < n) {
    const c = s[i];
    if (c === ' ' || c === '\t' || c === '`' || c === '\r' || c === '$' || c === '*' || c === ';') {
      i++;
      continue;
    }
    if (c === '"') {
      // Chord symbol or annotation.
      const j = s.indexOf('"', i + 1);
      i = j < 0 ? n : j + 1;
      continue;
    }
    if (c === '!') {
      const j = s.indexOf('!', i + 1);
      if (j < 0) {
        i++; // old-style line break marker
        continue;
      }
      st.decos.push(s.slice(i + 1, j).trim());
      i = j + 1;
      continue;
    }
    if (c === '+') {
      const j = s.indexOf('+', i + 1);
      if (j > i + 1 && /^[\w().<>-]+$/.test(s.slice(i + 1, j))) {
        st.decos.push(s.slice(i + 1, j));
        i = j + 1;
      } else i++;
      continue;
    }
    if (c === '{') {
      // Grace notes are not part of the playable timeline.
      const j = s.indexOf('}', i + 1);
      i = j < 0 ? n : j + 1;
      continue;
    }
    if (c === '[') {
      const nx = s[i + 1] ?? '';
      if (/[A-Za-z]/.test(nx) && s[i + 2] === ':') {
        const j = s.indexOf(']', i);
        const end = j < 0 ? n : j;
        out.push({ t: 'field', name: nx, value: s.slice(i + 3, end).trim() });
        i = end + 1;
        continue;
      }
      if (/\d/.test(nx)) {
        const m = sticky(RE_ENDING_NUMS, s, i + 1);
        out.push({ t: 'ending', nums: parseEndingNumbers(m ? m[0] : nx) });
        i = i + 1 + (m ? m[0].length : 1);
        continue;
      }
      if (nx === '|') {
        const b = scanBar(s, i);
        if (b) {
          out.push(b.item);
          i = b.next;
          continue;
        }
      }
      i = scanChord(s, i, out, st);
      continue;
    }
    if (c === '|' || c === ':' || (c === '.' && s[i + 1] === '|')) {
      const b = scanBar(s, i);
      if (b) {
        out.push(b.item);
        i = b.next;
      } else i++;
      continue;
    }
    if (c === '(') {
      const m = sticky(RE_TUPLET, s, i);
      if (m) {
        const p = parseInt(m[1], 10);
        const q = m[2] ? parseInt(m[2], 10) : null;
        const r = m[3] ? parseInt(m[3], 10) : null;
        if (p >= 2 && p <= 16) out.push({ t: 'tuplet', p, q, r });
        i += m[0].length;
      } else i++; // slur
      continue;
    }
    if (c === ')') {
      i++;
      continue;
    }
    if (c === '-') {
      const last = lastNotes();
      if (last) for (const p of last.pitches) p.tie = true;
      i++;
      continue;
    }
    if (c === '>' || c === '<') {
      let k = i;
      while (s[k] === c) k++;
      out.push({ t: 'broken', dir: c === '>' ? 1 : -1, n: Math.min(3, k - i) });
      i = k;
      continue;
    }
    if (c === '&') {
      out.push({ t: 'overlay' });
      i++;
      continue;
    }
    let m = sticky(RE_NOTE, s, i);
    if (m) {
      const letter = m[2].toUpperCase();
      const pitch: AbcPitch = {
        acc: m[1] ? ACC_VALUE[m[1]] : null,
        letter,
        octave: octaveOf(m[2], m[3]),
        len: lengthOf(m[4], m[5], m[6]),
        tie: false,
      };
      i += m[0].length;
      if (s[i] === '-') {
        pitch.tie = true;
        i++;
      }
      const decos = st.decos;
      st.decos = [];
      const finger = takeFinger(decos);
      if (finger !== undefined) pitch.finger = finger;
      out.push({ t: 'notes', pitches: [pitch], len: 1, decos });
      continue;
    }
    m = sticky(RE_REST, s, i);
    if (m) {
      const decos = st.decos;
      st.decos = [];
      out.push({ t: 'rest', len: lengthOf(m[2], m[3], m[4]), decos });
      i += m[0].length;
      continue;
    }
    m = sticky(RE_MREST, s, i);
    if (m) {
      out.push({ t: 'mrest', bars: Math.max(1, Math.min(999, m[2] ? parseInt(m[2], 10) : 1)) });
      i += m[0].length;
      continue;
    }
    m = sticky(RE_SPACER, s, i);
    if (m) {
      i += m[0].length;
      continue;
    }
    // Shorthand decorations (~ . H..W h..w), stray digits and anything unknown are skipped.
    i++;
  }
}

/** Scans a chord "[CEG]2" starting at the '['. Returns the index after it. */
function scanChord(s: string, i: number, out: Item[], st: ScanState): number {
  const n = s.length;
  let j = i + 1;
  const pitches: AbcPitch[] = [];
  const decos = st.decos;
  st.decos = [];
  let innerFinger: number | undefined;
  while (j < n && s[j] !== ']') {
    const c = s[j];
    if (c === '!') {
      const k = s.indexOf('!', j + 1);
      if (k < 0 || k > s.indexOf(']', j)) {
        j++;
        continue;
      }
      const d = s.slice(j + 1, k).trim();
      if (/^[1-5]$/.test(d)) innerFinger = parseInt(d, 10);
      else decos.push(d);
      j = k + 1;
      continue;
    }
    if (c === '"') {
      const k = s.indexOf('"', j + 1);
      j = k < 0 ? n : k + 1;
      continue;
    }
    const m = sticky(RE_NOTE, s, j);
    if (m) {
      const p: AbcPitch = {
        acc: m[1] ? ACC_VALUE[m[1]] : null,
        letter: m[2].toUpperCase(),
        octave: octaveOf(m[2], m[3]),
        len: lengthOf(m[4], m[5], m[6]),
        tie: false,
      };
      j += m[0].length;
      if (s[j] === '-') {
        p.tie = true;
        j++;
      }
      if (innerFinger !== undefined) {
        p.finger = innerFinger;
        innerFinger = undefined;
      }
      pitches.push(p);
      continue;
    }
    j++;
  }
  j++; // ']'
  const lm = /(\d*)(\/*)(\d*)/y;
  lm.lastIndex = j;
  const lenMatch = lm.exec(s);
  let len = 1;
  if (lenMatch && lenMatch[0].length) {
    len = lengthOf(lenMatch[1], lenMatch[2], lenMatch[3]);
    j += lenMatch[0].length;
  }
  let tieAll = false;
  if (s[j] === '-') {
    tieAll = true;
    j++;
  }
  if (pitches.length) {
    if (tieAll) for (const p of pitches) p.tie = true;
    const finger = takeFinger(decos);
    if (finger !== undefined && pitches[0].finger === undefined) pitches[0].finger = finger;
    out.push({ t: 'notes', pitches, len, decos });
  }
  return j;
}

/** Applies broken rhythm (a>b, a<b, a>>b, ...) to the neighbouring notes/rests. */
function applyBrokenRhythm(items: Item[]): void {
  const isTimed = (it: Item | undefined): it is Extract<Item, { t: 'notes' | 'rest' }> =>
    !!it && (it.t === 'notes' || it.t === 'rest');
  for (let k = 0; k < items.length; k++) {
    const it = items[k];
    if (it.t !== 'broken') continue;
    const prev = items[k - 1];
    let b = k + 1;
    while (b < items.length && items[b].t === 'tuplet') b++;
    const next = items[b];
    if (!isTimed(prev) || !isTimed(next)) continue;
    const small = Math.pow(0.5, it.n);
    const big = 2 - small;
    if (it.dir === 1) {
      prev.len *= big;
      next.len *= small;
    } else {
      prev.len *= small;
      next.len *= big;
    }
  }
}

// ------------------------------------------------------------------ fields

export interface AbcKey {
  fifths: number;
  mode?: 'major' | 'minor';
  /** Accidental per letter (A..G) in semitones. */
  acc: Record<string, number>;
}

interface VoiceProps {
  clef?: string;
  name?: string;
  sname?: string;
  octave?: number;
  transpose?: number;
}

const TONIC_FIFTHS: Record<string, number> = { C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, F: -1 };
const MODE_OFFSET: Record<string, number> = { maj: 0, ion: 0, min: -3, aeo: -3, m: -3, mix: -1, dor: -2, phr: -4, lyd: 1, loc: -5 };
const SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];
const FLAT_ORDER = ['B', 'E', 'A', 'D', 'G', 'C', 'F'];
/** Normalised mode key ('maj', 'm', 'dor', ...) for a mode word, or null when it is not a mode. */
function modeKeyOf(word: string): string | null {
  const w = word.toLowerCase();
  if (w === 'm') return 'm';
  const k = w.slice(0, 3);
  return k in MODE_OFFSET && k !== 'm' ? k : null;
}
const CLEF_WORDS = /^(treble|bass|alto|tenor|perc|none|baritone|soprano|mezzosoprano|[GCF])\d?([+-]8)?$/i;

export function keyAccidentals(fifths: number): Record<string, number> {
  const acc: Record<string, number> = { A: 0, B: 0, C: 0, D: 0, E: 0, F: 0, G: 0 };
  if (fifths > 0) for (let k = 0; k < Math.min(7, fifths); k++) acc[SHARP_ORDER[k]] = 1;
  if (fifths < 0) for (let k = 0; k < Math.min(7, -fifths); k++) acc[FLAT_ORDER[k]] = -1;
  return acc;
}

/** Splits a field value into tokens, keeping quoted strings together. */
function fieldTokens(value: string): string[] {
  const out: string[] = [];
  const re = /(\S*?"[^"]*"\S*|\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(value))) out.push(m[1]);
  return out;
}

function unquote(v: string): string {
  return v.replace(/^"(.*)"$/, '$1');
}

function readVoiceProp(tok: string, props: VoiceProps): boolean {
  const kv = /^([A-Za-z-]+)=(.*)$/.exec(tok);
  if (kv) {
    const k = kv[1].toLowerCase();
    const v = unquote(kv[2]);
    if (k === 'clef') props.clef = v.toLowerCase();
    else if (k === 'name' || k === 'nm') props.name = v;
    else if (k === 'subname' || k === 'snm' || k === 'sname') props.sname = v;
    else if (k === 'octave') {
      const o = parseInt(v, 10);
      if (Number.isFinite(o) && Math.abs(o) <= 4) props.octave = o;
    } else if (k === 'transpose') {
      const t = parseInt(v, 10);
      if (Number.isFinite(t) && Math.abs(t) <= 48) props.transpose = t;
    }
    return true;
  }
  if (CLEF_WORDS.test(tok)) {
    props.clef = tok.toLowerCase();
    return true;
  }
  return false;
}

/**
 * Parses a K: field value. `key` is null when the field does not name a key (e.g. only
 * "clef=bass"); "none" gives C without key signature.
 */
export function parseKeyField(value: string): { key: AbcKey | null; props: VoiceProps; none: boolean } {
  const tokens = fieldTokens(value);
  const props: VoiceProps = {};
  let key: AbcKey | null = null;
  let none = false;
  let k = 0;
  const t0 = tokens[0] ?? '';
  const tm = /^([A-G])([#b]?)([A-Za-z]*)$/.exec(t0);
  if (/^none$/i.test(t0) || /^H[Pp]$/.test(t0)) {
    key = { fifths: 0, acc: keyAccidentals(0) };
    none = true;
    k = 1;
  } else if (tm && (!tm[3] || modeKeyOf(tm[3]) !== null)) {
    let modeStr = tm[3].toLowerCase();
    k = 1;
    if (!modeStr && tokens[1] && modeKeyOf(tokens[1]) !== null) {
      modeStr = tokens[1].toLowerCase();
      k = 2;
    }
    const modeKey = modeStr ? (modeKeyOf(modeStr) ?? 'maj') : 'maj';
    const offset = MODE_OFFSET[modeKey];
    let fifths = TONIC_FIFTHS[tm[1]] + (tm[2] === '#' ? 7 : tm[2] === 'b' ? -7 : 0) + offset;
    while (fifths > 7) fifths -= 12;
    while (fifths < -7) fifths += 12;
    const mode = modeKey === 'maj' || modeKey === 'ion' ? 'major' : modeKey === 'min' || modeKey === 'aeo' || modeKey === 'm' ? 'minor' : undefined;
    key = { fifths, acc: keyAccidentals(fifths) };
    if (mode) key.mode = mode;
  } else if (!t0) {
    key = { fifths: 0, acc: keyAccidentals(0) };
    none = true;
  }
  let explicitOnly = false;
  const explicit: [string, number][] = [];
  for (; k < tokens.length; k++) {
    const tok = tokens[k];
    const am = /^(\^\^|\^|__|_|=)([A-Ga-g])$/.exec(tok);
    if (am) {
      explicit.push([am[2].toUpperCase(), ACC_VALUE[am[1]]]);
      continue;
    }
    if (/^exp$/i.test(tok)) {
      explicitOnly = true;
      continue;
    }
    readVoiceProp(tok, props);
  }
  if (explicit.length || explicitOnly) {
    if (!key) key = { fifths: 0, acc: keyAccidentals(0) };
    if (explicitOnly) key.acc = keyAccidentals(0);
    for (const [letter, v] of explicit) key.acc[letter] = v;
  }
  return { key, props, none };
}

/** Parses an M: value: "6/8", "C", "C|", "(2+3)/8", "none". undefined = unparseable. */
export function parseMeter(value: string): { num: number; den: number } | null | undefined {
  const v = value.trim();
  if (/^C\|$/.test(v)) return { num: 2, den: 2 };
  if (/^C$/.test(v)) return { num: 4, den: 4 };
  if (!v || /^none$/i.test(v)) return null;
  const m = /^\(?\s*([\d\s+]+?)\s*\)?\s*\/\s*(\d+)/.exec(v);
  if (!m) return undefined;
  const num = m[1]
    .split('+')
    .map((x) => parseInt(x.trim(), 10))
    .filter((x) => Number.isFinite(x) && x > 0)
    .reduce((a, b) => a + b, 0);
  const den = parseInt(m[2], 10);
  if (!(num >= 1 && num <= 64) || !(den >= 1 && den <= 64) || (den & (den - 1)) !== 0) return undefined;
  return { num, den };
}

/** Parses an L: value into beats (quarter notes), e.g. "1/8" -> 0.5. */
export function parseUnitLength(value: string): number | null {
  const m = /^\s*(\d+)\s*(?:\/\s*(\d+))?/.exec(value);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  const d = m[2] ? parseInt(m[2], 10) : 1;
  if (!(n > 0 && d > 0)) return null;
  return (4 * n) / d;
}

const TEMPO_WORDS: [RegExp, number][] = [
  [/grave/i, 40],
  [/largo/i, 50],
  [/lento/i, 55],
  [/adagio/i, 70],
  [/andantino/i, 95],
  [/andante/i, 85],
  [/moderato/i, 110],
  [/allegretto/i, 115],
  [/allegro/i, 135],
  [/vivace/i, 155],
  [/presto/i, 175],
];

/**
 * Parses a Q: value into quarter notes per minute.
 * Q:1/4=120, Q:3/8=60 (dotted quarter = 60 -> 90), Q:1/4 3/8=40 (sum), Q:"Allegro" 1/4=120.
 * The deprecated bare form Q:120 is read as quarter notes per minute (as modern tools do);
 * Q:C=120 / Q:C2=120 counts unit note lengths.
 */
export function parseTempo(value: string, unitBeats: number): number | null {
  const text = value.replace(/"[^"]*"/g, ' ');
  const eq = /((?:\d+\s*\/\s*\d+\s*)+)=\s*(\d+(?:\.\d+)?)/.exec(text);
  if (eq) {
    let whole = 0;
    const fr = /(\d+)\s*\/\s*(\d+)/g;
    let m: RegExpExecArray | null;
    while ((m = fr.exec(eq[1]))) {
      const d = parseInt(m[2], 10);
      if (d > 0) whole += parseInt(m[1], 10) / d;
    }
    const per = parseFloat(eq[2]);
    return whole > 0 && per > 0 ? per * whole * 4 : null;
  }
  const c = /C(\d*)\s*=\s*(\d+(?:\.\d+)?)/.exec(text);
  if (c) {
    const per = parseFloat(c[2]);
    const units = c[1] ? parseInt(c[1], 10) : 1;
    return per > 0 ? per * units * unitBeats : null;
  }
  const bare = /^\s*(\d+(?:\.\d+)?)\s*$/.exec(text);
  if (bare) {
    const v = parseFloat(bare[1]);
    return v > 0 ? v : null;
  }
  const quoted = /"([^"]*)"/.exec(value)?.[1] ?? '';
  for (const [re, bpm] of TEMPO_WORDS) if (re.test(quoted)) return bpm;
  return null;
}

// ------------------------------------------------------------------ interpretation

interface Voice {
  id: string;
  props: VoiceProps;
  key: AbcKey;
  keyKnown: boolean;
  unit: number;
  meter: { num: number; den: number } | null;
  measures: ScoreMeasure[];
  cur: ScoreMeasure;
  hasContent: boolean;
  /**
   * Position in the current measure, in beats, at full precision. Only stored values are rounded:
   * rounding the running sum would let tuplets drift off the beat grid.
   */
  offset: number;
  barAcc: Map<string, number>;
  vel: number;
  tuplet: { factor: number; remaining: number } | null;
  /** Pending ties: written pitch ("F4") -> sounding midi of the tied note. */
  ties: Map<string, number>;
  noteCount: number;
  midiSum: number;
}

const BODY_FIELDS = new Set(['I', 'K', 'L', 'M', 'm', 'N', 'P', 'Q', 'R', 'r', 's', 'T', 'U', 'V', 'W', 'w', '+']);

function stripComment(line: string): string {
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') inQuote = !inQuote;
    else if (c === '%' && !inQuote && line[i - 1] !== '\\') return line.slice(0, i);
  }
  return line;
}

/**
 * Splits the text into logical lines: comments removed, continuations (trailing backslash)
 * joined. Comment-only lines and directives are dropped entirely, so an empty string in the
 * result always stands for a really blank line (which ends a tune in ABC 2.1).
 */
function logicalLines(text: string): string[] {
  const raw = text.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let carry = '';
  for (const r of raw) {
    if (/^\s*%/.test(r)) continue; // comment line, stylesheet or %%MIDI directive
    const line = stripComment(r).replace(/\s+$/, '');
    if (line.endsWith('\\')) {
      carry += line.slice(0, -1) + ' ';
      continue;
    }
    out.push(carry + line);
    carry = '';
  }
  if (carry) out.push(carry);
  return out;
}

/** Characters that may appear in a line of ABC music once strings, decorations and inline fields are removed. */
const MUSIC_LINE = /^[A-Ga-gzxyZX,'\d/\s|:[\]\-<>()^_=.~{}&$*`HLMOPSTuv]*$/;

/**
 * True when a body line can be ABC: a field line, or music made only of note letters, rests,
 * bar lines, lengths and the common shorthand decorations. Prose fails because ordinary words
 * use letters (h i k l n o p r s t w ...) that cannot occur in music.
 */
function isAbcBodyLine(line: string): boolean {
  if (/^[A-Za-z+]:/.test(line)) return true;
  const bare = line
    .replace(/"[^"]*"/g, ' ')
    .replace(/![^!]*!/g, ' ')
    .replace(/\+[^+\s]*\+/g, ' ')
    .replace(/\[[A-Za-z]:[^\]]*\]/g, ' ');
  return MUSIC_LINE.test(bare);
}

/**
 * Index where the tune body ends. ABC 2.1 ends a tune at a blank line; to stay lenient with
 * typed input, the body continues past a blank line when the next block is still music.
 */
function bodyEnd(lines: readonly string[], from: number, to: number): number {
  let seenMusic = false;
  for (let i = from; i < to; i++) {
    if (lines[i].trim()) {
      seenMusic = true;
      continue;
    }
    if (!seenMusic) continue; // blank lines right after the header
    let j = i + 1;
    while (j < to && !lines[j].trim()) j++;
    let k = j;
    while (k < to && lines[k].trim()) k++;
    if (j >= to || !lines.slice(j, k).every(isAbcBodyLine)) return i;
    i = k - 1;
  }
  return to;
}

/** Parses ABC text into a SongDraft (the first tune in the file). */
export function parseAbc(text: string, fileName?: string): SongDraft {
  try {
    return parseAbcUnchecked(text, fileName);
  } catch (e) {
    if (isImportError(e)) throw e;
    throw ImportErrors.generic(e);
  }
}

function parseAbcUnchecked(text: string, fileName?: string): SongDraft {
  if (!text || !text.trim()) throw ImportErrors.empty();
  const lines = logicalLines(text.replace(/^\uFEFF/, ''));

  // Locate the first tune: from the first X: line (or the first field line) to the next X:.
  let startIdx = lines.findIndex((l) => /^X:/.test(l));
  if (startIdx < 0) startIdx = lines.findIndex((l) => /^[A-Za-z]:/.test(l));
  if (startIdx < 0) {
    // Header-less snippet ("CDEF|GABc|"): accepted when it only contains ABC music symbols.
    const bare = lines.join('\n').replace(/"[^"]*"/g, '').replace(/![^!\n]*!/g, '');
    if (!/[A-Ga-g]/.test(bare) || !/^[A-Ga-gzxZX,'\d/\s|:[\]\-<>()^_=.~{}&]*$/.test(bare)) throw ImportErrors.noAbcTune();
    lines.unshift('K:C');
    startIdx = 0;
  }
  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^X:/.test(lines[i])) {
      endIdx = i;
      break;
    }
  }
  const tune = lines.slice(startIdx, endIdx);

  // ---- header
  let title = '';
  const composers: string[] = [];
  const extras: string[] = [];
  let meter: { num: number; den: number } | null = { num: 4, den: 4 };
  let unit: number | null = null;
  let tempoValue: string | null = null;
  let key: AbcKey = { fifths: 0, acc: keyAccidentals(0) };
  let keyKnown = false;
  const headerProps: VoiceProps = {};
  const declared: { id: string; props: VoiceProps }[] = [];
  let k = 0;
  let sawK = false;
  let lastField = '';
  for (; k < tune.length; k++) {
    const line = tune[k];
    if (!line.trim()) continue;
    const fm = /^([A-Za-z+]):\s?(.*)$/.exec(line);
    if (!fm) break; // music without K: (lenient)
    let [, name, value] = fm;
    value = value.trim();
    if (name === '+') name = lastField;
    else lastField = name;
    switch (name) {
      case 'T':
        if (!title && !isPlaceholderTitle(value)) title = value;
        break;
      case 'C':
        if (value) composers.push(value);
        break;
      case 'O':
        if (value) extras.push(`Origin: ${value}`);
        break;
      case 'S':
        if (value) extras.push(`Source: ${value}`);
        break;
      case 'N':
      case 'Z':
      case 'B':
        if (value) extras.push(value);
        break;
      case 'M': {
        const m = parseMeter(value);
        if (m !== undefined) meter = m;
        break;
      }
      case 'L':
        unit = parseUnitLength(value) ?? unit;
        break;
      case 'Q':
        tempoValue = value;
        break;
      case 'V': {
        const toks = fieldTokens(value);
        if (toks[0]) {
          const props: VoiceProps = {};
          for (const t of toks.slice(1)) readVoiceProp(t, props);
          const ex = declared.find((d) => d.id === toks[0]);
          if (ex) Object.assign(ex.props, props);
          else declared.push({ id: toks[0], props });
        }
        break;
      }
      case 'K': {
        const r = parseKeyField(value);
        if (r.key) {
          key = r.key;
          keyKnown = !r.none;
        }
        Object.assign(headerProps, r.props);
        sawK = true;
        break;
      }
      default:
        break;
    }
    if (sawK) {
      k++;
      break;
    }
  }
  // Default unit note length: 1/16 for meters below 3/4, else 1/8.
  const meterValue = meter ? meter.num / meter.den : 1;
  const defaultUnit = unit ?? (meterValue < 0.75 ? 0.25 : 0.5);
  /** Tune-wide defaults; body fields before the first voice update these. */
  const g: GlobalState = {
    key,
    keyKnown,
    meter,
    unit: defaultUnit,
    props: headerProps,
    tempo: tempoValue !== null ? parseTempo(tempoValue, defaultUnit) : null,
  };

  // ---- body tokens
  const items: Item[] = [];
  const st: ScanState = { decos: [] };
  const end = bodyEnd(tune, k, tune.length);
  for (; k < end; k++) {
    const line = tune[k];
    if (!line.trim()) continue;
    const fm = /^([A-Za-z+]):(.*)$/.exec(line);
    if (fm && BODY_FIELDS.has(fm[1])) {
      const name = fm[1];
      if (name === 'K' || name === 'M' || name === 'L' || name === 'Q' || name === 'V') {
        items.push({ t: 'field', name, value: fm[2].trim() });
      }
      continue; // lyrics, words, parts, remarks, ... are not needed for playback
    }
    scanMusic(line, items, st);
  }
  applyBrokenRhythm(items);

  // ---- interpretation
  const voices: Voice[] = [];
  const makeVoice = (id: string, props: VoiceProps): Voice => {
    const v: Voice = {
      id,
      props: { ...g.props, ...props },
      key: { ...g.key, acc: { ...g.key.acc } },
      keyKnown: g.keyKnown,
      unit: g.unit,
      meter: g.meter,
      measures: [],
      cur: emptyMeasure(g.meter),
      hasContent: false,
      offset: 0,
      barAcc: new Map(),
      vel: DEFAULT_VELOCITY,
      tuplet: null,
      ties: new Map(),
      noteCount: 0,
      midiSum: 0,
    };
    if (g.keyKnown) v.cur.keys.push(g.key.mode ? { offset: 0, fifths: g.key.fifths, mode: g.key.mode } : { offset: 0, fifths: g.key.fifths });
    voices.push(v);
    return v;
  };
  const getVoice = (id: string): Voice => {
    const found = voices.find((v) => v.id === id);
    if (found) return found;
    const decl = declared.find((d) => d.id === id);
    return makeVoice(id, decl ? decl.props : {});
  };
  // Voices declared in the header exist from the start; music before any V: goes to the first.
  for (const d of declared) getVoice(d.id);
  let cur: Voice | null = voices[0] ?? null;
  const voice = (): Voice => (cur ??= getVoice('1'));

  const closeBar = (v: Voice, backward: number, stop: boolean, forward: boolean, ending: number[] | null) => {
    if (!v.hasContent) {
      const prev = v.measures[v.measures.length - 1];
      if (prev) {
        prev.backwardTimes = Math.max(prev.backwardTimes, backward);
        prev.endingStop ||= stop;
      }
      v.cur.forward ||= forward;
      if (ending) v.cur.endingStart = ending;
    } else {
      v.cur.length = Math.max(v.cur.length, v.offset);
      v.cur.backwardTimes = Math.max(v.cur.backwardTimes, backward);
      v.cur.endingStop ||= stop;
      v.measures.push(v.cur);
      v.cur = emptyMeasure(v.meter);
      v.cur.forward = forward;
      v.cur.endingStart = ending;
      v.offset = 0;
      v.hasContent = false;
    }
    v.barAcc.clear();
  };

  const tupletFactor = (v: Voice): number => {
    const t = v.tuplet;
    if (!t) return 1;
    t.remaining--;
    if (t.remaining <= 0) v.tuplet = null;
    return t.factor;
  };

  const applyDecos = (v: Voice, decos: string[]) => {
    for (const d of decos) {
      const vel = dynamicToVelocity(d);
      if (vel !== null) v.vel = vel;
    }
  };

  for (const it of items) {
    switch (it.t) {
      case 'field': {
        if (it.name === 'V') {
          const toks = fieldTokens(it.value);
          if (!toks[0]) break;
          const v = getVoice(toks[0]);
          for (const t of toks.slice(1)) readVoiceProp(t, v.props);
          cur = v;
          break;
        }
        if (cur) applyField(cur, it.name, it.value);
        else applyGlobalField(g, it.name, it.value);
        break;
      }
      case 'notes': {
        const v = voice();
        applyDecos(v, it.decos);
        const factor = tupletFactor(v);
        const newTies = new Map<string, number>();
        let advance: number | null = null;
        for (const p of it.pitches) {
          const written = `${p.letter}${p.octave}`;
          let midi: number;
          if (p.acc !== null) {
            v.barAcc.set(written, p.acc);
            midi = (p.octave + 1) * 12 + LETTER_PC[p.letter] + p.acc;
            midi += 12 * (v.props.octave ?? 0) + (v.props.transpose ?? 0);
          } else if (v.ties.has(written)) {
            midi = v.ties.get(written)!;
          } else {
            const alter = v.barAcc.get(written) ?? v.key.acc[p.letter] ?? 0;
            midi = (p.octave + 1) * 12 + LETTER_PC[p.letter] + alter;
            midi += 12 * (v.props.octave ?? 0) + (v.props.transpose ?? 0);
          }
          const exact = p.len * it.len * v.unit * factor;
          if (advance === null) advance = exact;
          const dur = roundBeat(exact);
          if (dur <= 0) continue;
          v.cur.notes.push({
            offset: roundBeat(v.offset),
            dur,
            midi,
            vel: v.vel,
            tieStart: p.tie,
            ...(p.finger !== undefined ? { finger: p.finger } : {}),
          });
          v.noteCount++;
          v.midiSum += midi;
          if (p.tie) newTies.set(written, midi);
        }
        v.ties = newTies;
        if (advance && advance > 0) {
          v.offset += advance;
          v.hasContent = true;
        }
        break;
      }
      case 'rest': {
        const v = voice();
        applyDecos(v, it.decos);
        const dur = it.len * v.unit * tupletFactor(v);
        v.ties.clear();
        if (dur > 0) {
          v.offset += dur;
          v.hasContent = true;
        }
        break;
      }
      case 'mrest': {
        const v = voice();
        const barLen = v.meter ? (v.meter.num * 4) / v.meter.den : 4;
        v.ties.clear();
        for (let b = 0; b < it.bars; b++) {
          v.offset += barLen;
          v.hasContent = true;
          if (b < it.bars - 1) closeBar(v, 0, false, false, null);
        }
        break;
      }
      case 'bar': {
        const v = voice();
        closeBar(v, it.left > 0 ? it.left + 1 : 0, it.thick, it.right > 0, it.ending);
        break;
      }
      case 'ending': {
        const v = voice();
        if (v.hasContent) closeBar(v, 0, false, false, it.nums);
        else v.cur.endingStart = it.nums;
        break;
      }
      case 'tuplet': {
        const v = voice();
        const compound = !!v.meter && v.meter.num % 3 === 0 && v.meter.num > 3;
        const defaultQ: Record<number, number> = { 2: 3, 3: 2, 4: 3, 6: 2, 8: 3 };
        const q = it.q ?? defaultQ[it.p] ?? (compound ? 3 : 2);
        const r = it.r ?? it.p;
        v.tuplet = { factor: q / it.p, remaining: r };
        break;
      }
      case 'overlay': {
        const v = voice();
        v.cur.length = Math.max(v.cur.length, v.offset);
        v.offset = 0;
        v.ties.clear();
        break;
      }
      case 'broken':
        break;
    }
  }
  for (const v of voices) {
    if (v.hasContent) {
      v.cur.length = Math.max(v.cur.length, v.offset);
      v.measures.push(v.cur);
      v.hasContent = false;
    }
  }

  // ---- hands per voice
  const used = voices.filter((v) => v.noteCount > 0 && !/^perc/.test(v.props.clef ?? ''));
  if (used.length === 0) throw sawK ? ImportErrors.noNotes() : ImportErrors.noAbcTune();
  const hands = assignVoiceHands(used);
  const scoreVoices: ScoreVoice[] = used.map((v, i) => {
    for (const m of v.measures) for (const n of m.notes) n.hand = hands[i];
    return { id: v.id, measures: v.measures };
  });

  const lin = linearizeScore(scoreVoices);
  const notes = normalizeNotes(
    lin.notes.map((n) => {
      const d: SongDraft['notes'][number] = { midi: n.midi, start: n.start, dur: n.dur, vel: n.vel, hand: n.hand ?? 'R' };
      if (n.finger !== undefined) d.finger = n.finger;
      return d;
    }),
  );
  if (notes.length === 0) throw ImportErrors.noNotes();

  const tempos = [...lin.tempos];
  if (g.tempo && (tempos.length === 0 || tempos[0].beat > 0)) tempos.unshift({ beat: 0, bpm: g.tempo });

  const draft: SongDraft = {
    title: title || titleFromFileName(fileName).title || 'ABC',
    source: 'abc',
    notes,
  };
  if (composers.length) draft.artist = composers.join(', ');
  if (extras.length) draft.notesText = extras.join('\n');
  if (fileName) draft.originalFileName = fileName;
  if (tempos.length) draft.tempos = tempos;
  if (lin.timeSigs.length) draft.timeSigs = lin.timeSigs;
  if (lin.keySigs.length) draft.keySigs = lin.keySigs;
  return draft;
}

interface GlobalState {
  key: AbcKey;
  keyKnown: boolean;
  meter: { num: number; den: number } | null;
  unit: number;
  props: VoiceProps;
  tempo: number | null;
}

/** Applies a body field that appears before any voice to the tune-wide defaults. */
function applyGlobalField(g: GlobalState, name: string, value: string): void {
  switch (name) {
    case 'K': {
      const r = parseKeyField(value);
      Object.assign(g.props, r.props);
      if (r.key) {
        g.key = r.key;
        g.keyKnown = !r.none;
      }
      break;
    }
    case 'M': {
      const m = parseMeter(value);
      if (m !== undefined) g.meter = m;
      break;
    }
    case 'L': {
      const u = parseUnitLength(value);
      if (u) g.unit = u;
      break;
    }
    case 'Q': {
      const bpm = parseTempo(value, g.unit);
      if (bpm) g.tempo = bpm;
      break;
    }
    default:
      break;
  }
}

/** Applies an inline or body field (K, M, L, Q) to a voice. */
function applyField(v: Voice, name: string, value: string): void {
  switch (name) {
    case 'K': {
      const r = parseKeyField(value);
      Object.assign(v.props, r.props);
      if (r.key) {
        v.key = r.key;
        v.keyKnown = !r.none;
        if (!r.none) {
          const offset = roundBeat(v.offset);
          const ev = r.key.mode ? { offset, fifths: r.key.fifths, mode: r.key.mode } : { offset, fifths: r.key.fifths };
          v.cur.keys = v.cur.keys.filter((x) => Math.abs(x.offset - offset) > 1e-9);
          v.cur.keys.push(ev);
        }
      }
      break;
    }
    case 'M': {
      const m = parseMeter(value);
      if (m === undefined) break;
      v.meter = m;
      if (!v.hasContent) v.cur.timeSig = m;
      break;
    }
    case 'L': {
      const u = parseUnitLength(value);
      if (u) v.unit = u;
      break;
    }
    case 'Q': {
      const bpm = parseTempo(value, v.unit);
      if (bpm) v.cur.tempos.push({ offset: roundBeat(v.offset), bpm });
      break;
    }
    default:
      break;
  }
}

/**
 * Hands per voice: bass clef or a left-hand name (L, LH, left, links, bass) -> left; a
 * right-hand name -> right; otherwise the first voice plays right, the second left, and
 * further voices go to the hand whose voices are closest in pitch.
 */
function assignVoiceHands(voices: readonly Voice[]): Hand[] {
  const hands: (Hand | null)[] = voices.map((v) => {
    if (/^(bass|f)/.test(v.props.clef ?? '')) return 'L';
    return handHintFromName([v.id, v.props.name ?? '', v.props.sname ?? ''].join(' '));
  });
  const meanOf = (h: Hand) => mean(voices.filter((_, i) => hands[i] === h).map((v) => v.midiSum / v.noteCount));
  for (let i = 0; i < voices.length; i++) {
    if (hands[i]) continue;
    if (!hands.includes('R')) hands[i] = 'R';
    else if (!hands.includes('L')) hands[i] = 'L';
    else {
      const m = voices[i].midiSum / voices[i].noteCount;
      hands[i] = Math.abs(m - meanOf('R')) <= Math.abs(m - meanOf('L')) ? 'R' : 'L';
    }
  }
  return hands as Hand[];
}
