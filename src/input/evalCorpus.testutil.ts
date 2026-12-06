/**
 * Evaluation corpus for the microphone note detector, built from the real Salamander piano
 * samples (decoded in node). Used by pitchDetect.real.test.ts to measure detection accuracy and
 * false-positive rates. Test-only helper.
 */
import { midiToName } from '../core/music';
import { PitchDetector, type DetectorEvent, type PitchDetectorOptions } from './pitchDetect';
import { renderNote } from './realAudio.testutil';
import { addNoise, feed, highPass, mixInto, rng } from './testSignals';

export const EVAL_SR = 48000;

export interface Trial {
  name: string;
  signal: Float32Array;
  /** Notes actually played, with onset (ms). */
  played: { midi: number; onsetMs: number }[];
  /** Notes passed to setExpected. */
  expected: number[];
}

export interface TrialResult {
  trial: Trial;
  events: DetectorEvent[];
  /** Played notes that were reported ('on' within -80..+200 ms of the onset). */
  hits: number[];
  /** Played notes not reported. */
  misses: number[];
  /** Reported notes that were not played (false positives). */
  extras: number[];
  /** |reported onset - true onset| for hits (ms). */
  timingErrors: number[];
}

export function evaluate(trial: Trial, opts: Partial<PitchDetectorOptions> = {}): TrialResult {
  const d = new PitchDetector({ sampleRate: EVAL_SR, ...opts });
  d.setExpected(trial.expected);
  const events = feed<DetectorEvent>((b, t) => d.push(b, t), trial.signal, EVAL_SR);
  const ons = events.filter((e) => e.type === 'on');
  const hits: number[] = [];
  const misses: number[] = [];
  const timingErrors: number[] = [];
  const used = new Set<DetectorEvent>();
  for (const p of trial.played) {
    const ev = ons.find((e) => e.midi === p.midi && !used.has(e) && e.timeMs >= p.onsetMs - 80 && e.timeMs <= p.onsetMs + 200);
    if (ev) {
      used.add(ev);
      hits.push(p.midi);
      timingErrors.push(Math.abs(ev.timeMs - p.onsetMs));
    } else {
      misses.push(p.midi);
    }
  }
  const extras = ons.filter((e) => !used.has(e)).map((e) => e.midi);
  return { trial, events, hits, misses, extras, timingErrors };
}

async function render(notes: number[], lengthSec: number, startSec: number, gain = 0.6): Promise<Float32Array> {
  let sig: Float32Array = new Float32Array(Math.round(lengthSec * EVAL_SR));
  for (const n of notes) sig = mixInto(sig, await renderNote(n, EVAL_SR, lengthSec, startSec, gain));
  return sig;
}

const NOISE_DB = -66;

/** Single notes across the range, each with expected = itself and expected = nothing. */
export async function singleNoteTrials(from = 24, to = 105, step = 3, tabletMic = false): Promise<Trial[]> {
  const out: Trial[] = [];
  for (let n = from; n <= to; n += step) {
    let sig = addNoise(await render([n], 1.3, 0.3, 1), NOISE_DB, n);
    if (tabletMic) sig = highPass(sig, EVAL_SR, 150);
    const played = [{ midi: n, onsetMs: 300 }];
    out.push({ name: `${midiToName(n)} expected`, signal: sig, played, expected: [n] });
    out.push({ name: `${midiToName(n)} unexpected`, signal: sig, played, expected: [] });
  }
  return out;
}

/**
 * Wrong-note trials: one note is played while a different (octave / fifth / neighbour) note is
 * expected. The expected note must not be reported.
 */
export async function wrongExpectationTrials(from = 24, to = 100, step = 4): Promise<Trial[]> {
  const out: Trial[] = [];
  for (let n = from; n <= to; n += step) {
    const sig = addNoise(await render([n], 1.3, 0.3, 1), NOISE_DB, n + 1000);
    for (const iv of [12, -12, 19, 24, 7, 1, -1, 2]) {
      const m = n + iv;
      if (m < 21 || m > 108) continue;
      out.push({ name: `play ${midiToName(n)} expect ${midiToName(m)}`, signal: sig, played: [{ midi: n, onsetMs: 300 }], expected: [m] });
    }
  }
  return out;
}

export const CHORDS: number[][] = [
  [60, 64, 67], // C major
  [65, 69, 72], // F major
  [67, 71, 74], // G major
  [57, 60, 64], // A minor
  [62, 65, 69], // D minor
  [48, 60], // octave C3+C4
  [48, 52, 55], // C3 major
  [43, 55], // G2 + G3
  [36, 48], // C2 + C3
  [48, 64, 67], // C3 + E4 G4 (bass + right hand)
  [45, 60, 64, 69], // A2 + C4 E4 A4
  [41, 57, 60, 65], // F2 + A3 C4 F4
  [43, 59, 62, 67], // G2 + B3 D4 G4
  [72, 76, 79], // C5 major
  [76, 79, 84], // E5 G5 C6
  [60, 62], // second (cluster)
  [64, 65], // semitone cluster E4 F4
  [55, 62], // fifth G3 D4
];

/** Chords (all notes struck together), fully expected and with nothing expected. */
export async function chordTrials(chords = CHORDS): Promise<Trial[]> {
  const out: Trial[] = [];
  for (const c of chords) {
    const sig = addNoise(await render(c, 1.3, 0.3), NOISE_DB, c[0] * 7 + c.length);
    const played = c.map((midi) => ({ midi, onsetMs: 300 }));
    const name = c.map(midiToName).join('-');
    out.push({ name: `${name} expected`, signal: sig, played, expected: c });
    out.push({ name: `${name} unexpected`, signal: sig, played, expected: [] });
  }
  return out;
}

/**
 * A chord is played with one note left out while the full chord is expected: the left-out note
 * must not be reported (it is counted as an extra).
 */
export async function omittedNoteTrials(chords = CHORDS.filter((c) => c.length >= 3)): Promise<Trial[]> {
  const out: Trial[] = [];
  for (const c of chords) {
    for (let drop = 0; drop < c.length; drop++) {
      const playedNotes = c.filter((_, i) => i !== drop);
      const sig = addNoise(await render(playedNotes, 1.3, 0.3), NOISE_DB, c[drop] * 13);
      out.push({
        name: `${c.map(midiToName).join('-')} without ${midiToName(c[drop])}`,
        signal: sig,
        played: playedNotes.map((midi) => ({ midi, onsetMs: 300 })),
        expected: c,
      });
    }
  }
  return out;
}

/** Melodic sequences with ringing notes (no damping): later notes over sounding earlier ones. */
export async function sequenceTrials(): Promise<Trial[]> {
  const seqs: number[][] = [
    [60, 62, 64, 65, 67],
    [48, 60, 64, 67],
    [67, 64, 60, 55, 48],
    [60, 60, 67, 67, 69, 69, 67], // twinkle (re-strikes)
    [45, 57, 60, 64, 69],
  ];
  const out: Trial[] = [];
  for (const s of seqs) {
    const step = 0.45;
    const len = 0.3 + s.length * step + 0.8;
    let sig: Float32Array = new Float32Array(Math.round(len * EVAL_SR));
    const played: { midi: number; onsetMs: number }[] = [];
    for (let i = 0; i < s.length; i++) {
      const start = 0.3 + i * step;
      sig = mixInto(sig, await renderNote(s[i], EVAL_SR, len, start, 0.6));
      played.push({ midi: s[i], onsetMs: start * 1000 });
    }
    sig = addNoise(sig, NOISE_DB, s.length * 31);
    const name = s.map(midiToName).join(' ');
    out.push({ name: `${name} expected`, signal: sig, played, expected: [...new Set(s)] });
  }
  return out;
}

/**
 * Fast repeated notes (the same key struck again and again, e.g. "Twinkle Twinkle" or 8th-note
 * accompaniment), with slightly varying loudness (+-2.5 dB): damped (key released shortly before
 * the next strike) and with the pedal down (the previous strike still rings).
 */
export async function repeatedNoteTrials(notes = [48, 55, 60, 64, 67, 72, 79, 84], gaps = [0.2, 0.3, 0.45]): Promise<Trial[]> {
  const out: Trial[] = [];
  const r = rng(77);
  for (const n of notes) {
    for (const gap of gaps) {
      for (const pedal of [false, true]) {
        const count = 6;
        const len = 0.3 + count * gap + 0.6;
        let sig: Float32Array = new Float32Array(Math.round(len * EVAL_SR));
        const played: { midi: number; onsetMs: number }[] = [];
        for (let i = 0; i < count; i++) {
          const start = 0.3 + i * gap;
          const gain = 0.6 * Math.pow(10, ((r() * 2 - 1) * 2.5) / 20);
          const note = await renderNote(n, EVAL_SR, len, start, gain);
          if (!pedal) {
            // Key released 85% into the gap: damper decay (~-25 dB in 100 ms).
            const rel = Math.round((start + 0.85 * gap) * EVAL_SR);
            for (let j = rel; j < note.length; j++) note[j] *= Math.exp(-((j - rel) / EVAL_SR) * 30);
          }
          sig = mixInto(sig, note);
          played.push({ midi: n, onsetMs: start * 1000 });
        }
        sig = addNoise(sig, NOISE_DB, n * 3 + Math.round(gap * 100));
        out.push({ name: `${midiToName(n)} x${count} every ${gap * 1000} ms${pedal ? ' (pedal)' : ''}`, signal: sig, played, expected: [n] });
      }
    }
  }
  return out;
}

/** Noise-only trials: nothing may be reported. */
export function noiseTrials(): Trial[] {
  const len = EVAL_SR * 3;
  const white = addNoise(new Float32Array(len), -45, 11);
  const r = rng(5);
  const pink = new Float32Array(len);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < len; i++) {
    const w = r() * 2 - 1;
    b0 = 0.99765 * b0 + w * 0.099046;
    b1 = 0.963 * b1 + w * 0.2965164;
    b2 = 0.57 * b2 + w * 1.0526913;
    pink[i] = (b0 + b1 + b2 + w * 0.1848) * 0.01;
  }
  // Knocks / claps: short broadband bursts.
  const knocks = addNoise(new Float32Array(len), -70, 3);
  const rk = rng(9);
  for (let k = 0; k < 6; k++) {
    const at = Math.round((0.3 + k * 0.45) * EVAL_SR);
    for (let i = 0; i < 0.03 * EVAL_SR; i++) knocks[at + i] += (rk() * 2 - 1) * 0.3 * Math.exp(-i / (0.004 * EVAL_SR));
  }
  const all = [60, 64, 67, 48, 36, 72];
  return [
    { name: 'silence', signal: new Float32Array(len), played: [], expected: all },
    { name: 'white noise -45 dBFS', signal: white, played: [], expected: all },
    { name: 'pink noise', signal: pink, played: [], expected: all },
    { name: 'pink noise (nothing expected)', signal: pink, played: [], expected: [] },
    { name: 'knocks', signal: knocks, played: [], expected: all },
    { name: 'knocks (nothing expected)', signal: knocks, played: [], expected: [] },
  ];
}

export interface Summary {
  trials: number;
  played: number;
  hits: number;
  extras: number;
  trialsWithExtras: number;
  meanTimingErrorMs: number;
  maxTimingErrorMs: number;
}

export function summarize(results: TrialResult[]): Summary {
  let played = 0, hits = 0, extras = 0, withExtras = 0;
  const t: number[] = [];
  for (const r of results) {
    played += r.trial.played.length;
    hits += r.hits.length;
    extras += r.extras.length;
    if (r.extras.length) withExtras++;
    t.push(...r.timingErrors);
  }
  return {
    trials: results.length,
    played,
    hits,
    extras,
    trialsWithExtras: withExtras,
    meanTimingErrorMs: t.length ? t.reduce((a, b) => a + b, 0) / t.length : 0,
    maxTimingErrorMs: t.length ? Math.max(...t) : 0,
  };
}

export function describe(r: TrialResult): string {
  const f = (a: number[]) => a.map(midiToName).join(',');
  return `${r.trial.name}: hits[${f(r.hits)}] misses[${f(r.misses)}] extras[${f(r.extras)}]`;
}
