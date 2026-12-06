/**
 * Compact binary codec for NoteEvent[] (used for cloud storage of songs).
 *
 * Layout (all integers are unsigned LEB128 varints unless noted):
 *
 *   header (uncompressed):  'K' 'N' <version=1> <rawLength>
 *   payload (raw DEFLATE of the following "raw" block):
 *     count, ppq
 *     column 1: start  - zigzag delta from the previous note's start tick (first: from 0)
 *     column 2: dur    - duration in ticks
 *     column 3: midi   - one byte per note (0..127)
 *     column 4: vel    - one byte per note (0..127)
 *     column 5: hf     - (finger << 1) | handBit   (handBit: 0 = L, 1 = R; finger 0 = none)
 *
 * Musical time is quantised to TICKS_PER_BEAT (960) ticks per quarter note, which is far below
 * audible/visual resolution (~0.5 ms at 120 bpm). Values that already lie on the tick grid
 * round-trip exactly. Velocity is stored as 0..127 (vel * 127, rounded).
 *
 * Storing columns (struct-of-arrays) instead of rows lets DEFLATE find far more redundancy:
 * successive start deltas, durations and velocities are highly repetitive in real music.
 * Note order is preserved exactly (ids are re-assigned as the array index on decode, matching
 * the Song contract), so unsorted input is fine too (deltas are zigzag encoded).
 */
import { deflateSync, inflateSync } from 'fflate';
import type { NoteEvent } from '../core/types';

export const TICKS_PER_BEAT = 960;
const MAGIC_0 = 0x4b; // 'K'
const MAGIC_1 = 0x4e; // 'N'
const VERSION = 1;
/** Safety cap against corrupt/hostile input (a real piano piece has < 100k notes). */
const MAX_NOTES = 5_000_000;
/** Largest integer we can encode/decode exactly with float arithmetic. */
const MAX_SAFE = Number.MAX_SAFE_INTEGER;
/**
 * Largest absolute tick value accepted. Start ticks are stored as zigzag-encoded deltas, and a
 * delta between two ticks of opposite sign can be twice as large as either; zigzag doubles it
 * again. Limiting |ticks| to MAX_SAFE / 4 keeps every stored varint exactly representable, so
 * anything encodeNotes accepts is guaranteed to decode (~2.3e12 beats: far beyond any song).
 */
const MAX_TICKS = Math.floor(MAX_SAFE / 4);
/** Upper bound of the DEFLATE expansion ratio (258-byte matches coded in ~2 bits). */
const DEFLATE_MAX_RATIO = 1032;

export class CodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CodecError';
  }
}

// ------------------------------------------------------------------ byte writer / reader

class ByteWriter {
  private buf: Uint8Array;
  private pos = 0;

  constructor(initial: number) {
    this.buf = new Uint8Array(Math.max(16, initial));
  }

  private ensure(extra: number): void {
    if (this.pos + extra <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.pos + extra) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
  }

  byte(v: number): void {
    this.ensure(1);
    this.buf[this.pos++] = v;
  }

  /** Unsigned varint; uses arithmetic (not bit ops) so values up to 2^53 are exact. */
  varint(v: number): void {
    this.ensure(8);
    const buf = this.buf;
    let pos = this.pos;
    if (v < 0x80000000) {
      // fast path for 31-bit values (the overwhelmingly common case)
      while (v >= 0x80) {
        buf[pos++] = (v & 0x7f) | 0x80;
        v >>>= 7;
      }
      buf[pos++] = v;
    } else {
      while (v >= 0x80) {
        buf[pos++] = (v % 0x80) | 0x80;
        v = Math.floor(v / 0x80);
      }
      buf[pos++] = v;
    }
    this.pos = pos;
  }

  bytes(): Uint8Array {
    return this.buf.subarray(0, this.pos);
  }
}

class ByteReader {
  pos = 0;
  constructor(private readonly buf: Uint8Array) {}

  get remaining(): number {
    return this.buf.length - this.pos;
  }

  byte(): number {
    if (this.pos >= this.buf.length) throw new CodecError('Unexpected end of note data');
    return this.buf[this.pos++];
  }

  varint(): number {
    const buf = this.buf;
    let result = 0;
    let mul = 1;
    for (let i = 0; i < 8; i++) {
      if (this.pos >= buf.length) throw new CodecError('Unexpected end of note data');
      const b = buf[this.pos++];
      result += (b & 0x7f) * mul;
      if (b < 0x80) {
        if (result > MAX_SAFE) throw new CodecError('Varint out of range');
        return result;
      }
      mul *= 0x80;
    }
    throw new CodecError('Varint too long');
  }
}

const zigzag = (v: number): number => (v >= 0 ? v * 2 : -v * 2 - 1);
const unzigzag = (v: number): number => (v % 2 === 0 ? v / 2 : -(v + 1) / 2);

function toTicks(beats: number, what: string): number {
  if (!Number.isFinite(beats)) throw new CodecError(`Note ${what} is not a finite number`);
  const t = Math.round(beats * TICKS_PER_BEAT);
  if (Math.abs(t) > MAX_TICKS) throw new CodecError(`Note ${what} out of range`);
  return t;
}

function packHandFinger(n: NoteEvent): number {
  const handBit = n.hand === 'L' ? 0 : 1;
  const f = n.finger;
  const finger = typeof f === 'number' && Number.isInteger(f) && f >= 1 && f <= 0xffff ? f : 0;
  return finger * 2 + handBit;
}

// ------------------------------------------------------------------ public API

/**
 * Encode notes into a compact, deflated byte array. Throws CodecError on non-finite times.
 * MIDI numbers are clamped to 0..127, velocities to 0..1; fingers outside 1..65535 are dropped.
 */
export function encodeNotes(notes: readonly NoteEvent[], level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6): Uint8Array {
  const n = notes.length;
  if (n > MAX_NOTES) throw new CodecError(`Too many notes (${n})`);
  const w = new ByteWriter(n * 6 + 16);
  w.varint(n);
  w.varint(TICKS_PER_BEAT);

  let prev = 0;
  for (let i = 0; i < n; i++) {
    const t = toTicks(notes[i].start, 'start');
    w.varint(zigzag(t - prev));
    prev = t;
  }
  for (let i = 0; i < n; i++) {
    const d = notes[i].dur;
    let t = toTicks(d, 'duration');
    if (t <= 0) t = d > 0 ? 1 : 0; // keep strictly-positive durations positive
    w.varint(t);
  }
  for (let i = 0; i < n; i++) {
    const m = Math.round(notes[i].midi);
    w.byte(Number.isFinite(m) ? Math.min(127, Math.max(0, m)) : 0);
  }
  for (let i = 0; i < n; i++) {
    const v = notes[i].vel;
    w.byte(Number.isFinite(v) ? Math.round(Math.min(1, Math.max(0, v)) * 127) : 0);
  }
  for (let i = 0; i < n; i++) w.varint(packHandFinger(notes[i]));

  const raw = w.bytes();
  const deflated = deflateSync(raw, { level });
  const header = new ByteWriter(16);
  header.byte(MAGIC_0);
  header.byte(MAGIC_1);
  header.byte(VERSION);
  header.varint(raw.length);
  const head = header.bytes();
  const out = new Uint8Array(head.length + deflated.length);
  out.set(head, 0);
  out.set(deflated, head.length);
  return out;
}

/** Decode bytes produced by encodeNotes. Throws CodecError for corrupt or unknown data. */
export function decodeNotes(bytes: Uint8Array): NoteEvent[] {
  if (!(bytes instanceof Uint8Array)) throw new CodecError('Note data must be a Uint8Array');
  const hr = new ByteReader(bytes);
  if (hr.byte() !== MAGIC_0 || hr.byte() !== MAGIC_1) throw new CodecError('Not Klavio note data');
  const version = hr.byte();
  if (version !== VERSION) throw new CodecError(`Unsupported note data version ${version}`);
  const rawLength = hr.varint();
  // DEFLATE cannot expand data by more than ~1032:1, so a header claiming more than that is
  // corrupt; together with the absolute cap this prevents absurd allocations from bad input.
  const payload = bytes.length - hr.pos;
  if (rawLength > MAX_NOTES * 40 + 32 || rawLength > payload * DEFLATE_MAX_RATIO + 64) {
    throw new CodecError('Note data too large (corrupt header)');
  }

  let raw: Uint8Array;
  try {
    raw = inflateSync(bytes.subarray(hr.pos), { out: new Uint8Array(rawLength) });
  } catch (e) {
    throw new CodecError(`Corrupt note data (${e instanceof Error ? e.message : String(e)})`);
  }
  if (raw.length !== rawLength) throw new CodecError('Corrupt note data (length mismatch)');

  const r = new ByteReader(raw);
  const n = r.varint();
  if (n > MAX_NOTES || n * 5 > r.remaining) throw new CodecError('Corrupt note data (bad count)');
  const ppq = r.varint();
  if (ppq <= 0) throw new CodecError('Corrupt note data (bad resolution)');

  const starts = new Float64Array(n);
  let t = 0;
  for (let i = 0; i < n; i++) {
    t += unzigzag(r.varint());
    starts[i] = t;
  }
  const durs = new Float64Array(n);
  for (let i = 0; i < n; i++) durs[i] = r.varint();
  const midiStart = r.pos;
  r.pos += n;
  const velStart = r.pos;
  r.pos += n;
  if (r.pos > raw.length) throw new CodecError('Unexpected end of note data');

  const notes: NoteEvent[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const hf = r.varint();
    const finger = Math.floor(hf / 2);
    const note: NoteEvent = {
      id: i,
      midi: raw[midiStart + i],
      start: starts[i] / ppq,
      dur: durs[i] / ppq,
      vel: raw[velStart + i] / 127,
      hand: hf % 2 === 0 ? 'L' : 'R',
    };
    if (finger > 0) note.finger = finger;
    notes[i] = note;
  }
  if (r.remaining !== 0) throw new CodecError('Corrupt note data (trailing bytes)');
  return notes;
}

/** Quantise a note to exactly what survives an encode/decode round-trip (useful for tests/diffs). */
export function quantizeNote(n: NoteEvent, id = n.id): NoteEvent {
  const st = toTicks(n.start, 'start');
  let du = toTicks(n.dur, 'duration');
  if (du <= 0) du = n.dur > 0 ? 1 : 0;
  const m = Math.round(n.midi);
  const v = Number.isFinite(n.vel) ? Math.round(Math.min(1, Math.max(0, n.vel)) * 127) : 0;
  const hf = packHandFinger(n);
  const out: NoteEvent = {
    id,
    midi: Number.isFinite(m) ? Math.min(127, Math.max(0, m)) : 0,
    start: st / TICKS_PER_BEAT,
    dur: du / TICKS_PER_BEAT,
    vel: v / 127,
    hand: hf % 2 === 0 ? 'L' : 'R',
  };
  const finger = Math.floor(hf / 2);
  if (finger > 0) out.finger = finger;
  return out;
}
