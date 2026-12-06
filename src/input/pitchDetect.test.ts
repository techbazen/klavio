/**
 * PitchDetector on synthetic piano tones (48 kHz): inharmonic partials, two-stage decay, hammer
 * transient, background noise. Real recorded piano samples are covered by
 * pitchDetect.real.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { midiToName } from '../core/music';
import { PitchDetector, inharmonicityFor, partialFrequency, velocityFromDb, type DetectorEvent, type PitchDetectorOptions } from './pitchDetect';
import { addNoise, addPianoNote, feed, synthPianoNote } from './testSignals';

const SR = 48000;

interface Strike {
  midi: number;
  at: number; // seconds
  amplitude?: number;
  holdSec?: number;
}

function render(strikes: Strike[], lengthSec: number, noiseDb = -70, seed = 1): Float32Array {
  const buf = new Float32Array(Math.round(lengthSec * SR));
  for (const s of strikes) {
    addPianoNote(buf, { midi: s.midi, sampleRate: SR, lengthSec, startSec: s.at, amplitude: s.amplitude ?? 0.15, holdSec: s.holdSec, seed: s.midi * 31 + Math.round(s.at * 1000) });
  }
  return addNoise(buf, noiseDb, seed);
}

function run(signal: Float32Array, expected: number[], opts: Partial<PitchDetectorOptions> = {}, setup?: (d: PitchDetector) => void): DetectorEvent[] {
  const d = new PitchDetector({ sampleRate: SR, ...opts });
  d.setExpected(expected);
  setup?.(d);
  return feed<DetectorEvent>((b, t) => d.push(b, t), signal, SR);
}

const ons = (events: DetectorEvent[]) => events.filter((e) => e.type === 'on');
const names = (events: DetectorEvent[]) => ons(events).map((e) => midiToName(e.midi));

describe('model helpers', () => {
  it('inharmonicity rises towards the treble and stretches partials', () => {
    expect(inharmonicityFor(84)).toBeGreaterThan(inharmonicityFor(60));
    expect(inharmonicityFor(36)).toBeLessThan(inharmonicityFor(60));
    expect(partialFrequency(100, 1, 0.001)).toBeCloseTo(100, 9);
    expect(partialFrequency(100, 10, 0.001)).toBeGreaterThan(1000);
    expect(partialFrequency(100, 3, 0)).toBe(300);
  });

  it('maps level to velocity monotonically within 0..1', () => {
    expect(velocityFromDb(-90)).toBeGreaterThanOrEqual(0);
    expect(velocityFromDb(0)).toBeLessThanOrEqual(1);
    expect(velocityFromDb(-20)).toBeGreaterThan(velocityFromDb(-40));
  });

  it('validates the sample rate', () => {
    expect(() => new PitchDetector({ sampleRate: 0 })).toThrow(RangeError);
    expect(() => new PitchDetector({ sampleRate: Number.NaN })).toThrow(RangeError);
  });
});

describe('single notes', () => {
  // A1 .. C7 in minor thirds.
  const notes: number[] = [];
  for (let m = 33; m <= 96; m += 3) notes.push(m);

  it('detects expected single notes A1..C7 with accurate onsets and no extra notes', () => {
    const failures: string[] = [];
    for (const m of notes) {
      const sig = render([{ midi: m, at: 0.3 }], 1.2, -70, m);
      const ev = run(sig, [m]);
      const on = ons(ev);
      const hit = on.find((e) => e.midi === m);
      if (!hit) failures.push(`${midiToName(m)} missed`);
      else if (Math.abs(hit.timeMs - 300) > 30) failures.push(`${midiToName(m)} onset ${hit.timeMs.toFixed(0)} ms`);
      if (hit && !hit.expected) failures.push(`${midiToName(m)} not flagged expected`);
      const extra = on.filter((e) => e.midi !== m);
      if (extra.length) failures.push(`${midiToName(m)} extras ${names(extra)}`);
      if (on.filter((e) => e.midi === m).length > 1) failures.push(`${midiToName(m)} reported twice`);
    }
    expect(failures).toEqual([]);
  });

  it('detects single notes without expectation (wrong notes) from C2 upwards', () => {
    const failures: string[] = [];
    for (const m of notes.filter((x) => x >= 36)) {
      const sig = render([{ midi: m, at: 0.3 }], 1.2, -70, m + 100);
      const on = ons(run(sig, []));
      if (!on.some((e) => e.midi === m)) failures.push(`${midiToName(m)} missed`);
      const extra = on.filter((e) => e.midi !== m);
      if (extra.length) failures.push(`${midiToName(m)} extras ${names(extra)}`);
    }
    expect(failures).toEqual([]);
  });

  it('reports note off after the note is released', () => {
    const sig = render([{ midi: 64, at: 0.2, holdSec: 0.4 }], 1.5);
    const ev = run(sig, [64]);
    const on = ev.find((e) => e.type === 'on' && e.midi === 64);
    const off = ev.find((e) => e.type === 'off' && e.midi === 64);
    expect(on).toBeDefined();
    expect(off).toBeDefined();
    expect(off!.timeMs).toBeGreaterThan(600);
    expect(off!.timeMs).toBeLessThan(900);
  });

  it('louder strikes give higher velocities', () => {
    const v = (amplitude: number) => ons(run(render([{ midi: 60, at: 0.3, amplitude }], 0.9), [60]))[0]?.velocity ?? -1;
    const soft = v(0.02);
    const loud = v(0.3);
    expect(soft).toBeGreaterThan(0);
    expect(loud).toBeGreaterThan(soft);
    expect(loud).toBeLessThanOrEqual(1);
  });
});

describe('chords and octaves', () => {
  const chords: number[][] = [
    [60, 64, 67], // C major
    [65, 69, 72], // F major
    [48, 60], // octave C3 + C4
    [57, 60, 64], // A minor
    [43, 59, 62, 67], // G2 + B3 D4 G4
  ];

  for (const c of chords) {
    it(`detects the expected chord ${c.map(midiToName).join('-')}`, () => {
      const strikes = c.map((midi) => ({ midi, at: 0.3, amplitude: 0.1 }));
      const on = ons(run(render(strikes, 1.2, -70, c[0]), c));
      for (const m of c) expect(on.map((e) => e.midi), `missing ${midiToName(m)}`).toContain(m);
      expect(on.filter((e) => !c.includes(e.midi)).map((e) => midiToName(e.midi))).toEqual([]);
      for (const e of on) expect(Math.abs(e.timeMs - 300)).toBeLessThan(40);
    });
  }

  it('does not accept C4 when C3 is played (octave confusion upwards)', () => {
    const on = ons(run(render([{ midi: 48, at: 0.3 }], 1.2), [60]));
    expect(on.map((e) => e.midi)).not.toContain(60);
  });

  it('does not accept C3 when C4 is played (octave confusion downwards)', () => {
    const on = ons(run(render([{ midi: 60, at: 0.3 }], 1.2), [48]));
    expect(on.map((e) => e.midi)).not.toContain(48);
  });

  it('does not accept the fifth above (third harmonic) when only the root is played', () => {
    const on = ons(run(render([{ midi: 48, at: 0.3 }], 1.2), [67]));
    expect(on.map((e) => e.midi)).not.toContain(67);
  });

  it('does not accept a missing chord note', () => {
    // C-E-G expected, only C and G played.
    const on = ons(run(render([{ midi: 60, at: 0.3, amplitude: 0.1 }, { midi: 67, at: 0.3, amplitude: 0.1 }], 1.2), [60, 64, 67]));
    expect(on.map((e) => e.midi).sort()).toEqual([60, 67]);
  });

  it('does not accept a semitone neighbour of the played note', () => {
    for (const [played, expected] of [
      [60, 61],
      [60, 59],
      [72, 73],
    ]) {
      const on = ons(run(render([{ midi: played, at: 0.3 }], 1.0), [expected]));
      expect(on.map((e) => e.midi), `${midiToName(played)} vs ${midiToName(expected)}`).not.toContain(expected);
    }
  });
});

describe('sequences and re-strikes', () => {
  it('detects a melody over ringing notes, each note once', () => {
    const melody = [60, 62, 64, 65, 67];
    const strikes = melody.map((midi, i) => ({ midi, at: 0.3 + i * 0.4 }));
    const ev = run(render(strikes, 2.8), melody);
    const on = ons(ev);
    expect(on.map((e) => e.midi)).toEqual(melody);
    on.forEach((e, i) => expect(Math.abs(e.timeMs - (300 + i * 400))).toBeLessThan(40));
  });

  it('detects a re-strike of a ringing note', () => {
    const ev = run(render([{ midi: 64, at: 0.3 }, { midi: 64, at: 0.9 }], 1.8), [64]);
    const on = ons(ev).filter((e) => e.midi === 64);
    expect(on).toHaveLength(2);
    expect(Math.abs(on[1].timeMs - 900)).toBeLessThan(40);
  });

  it('does not report a ringing note again when the expectation changes', () => {
    const d = new PitchDetector({ sampleRate: SR });
    d.setExpected([60]);
    const sig = render([{ midi: 60, at: 0.2 }], 1.6);
    const half = Math.round(0.7 * SR);
    const first = feed<DetectorEvent>((b, t) => d.push(b, t), sig.subarray(0, half), SR);
    d.setExpected([60, 64]);
    const second = feed<DetectorEvent>((b, t) => d.push(b, t), sig.subarray(half), SR, 512, 700);
    expect(names(first)).toEqual(['C4']);
    expect(names(second)).toEqual([]);
  });
});

describe('noise robustness', () => {
  it('reports nothing for silence and for white noise', () => {
    const silence = new Float32Array(SR * 2);
    expect(ons(run(silence, [60, 64, 67]))).toEqual([]);
    const noise = addNoise(new Float32Array(SR * 2), -40, 3);
    expect(ons(run(noise, [60, 64, 67]))).toEqual([]);
    expect(ons(run(noise, []))).toEqual([]);
  });

  it('reports nothing for clicks / knocks', () => {
    const buf = addNoise(new Float32Array(SR * 2), -75, 5);
    for (let k = 0; k < 4; k++) {
      const at = Math.round((0.3 + k * 0.4) * SR);
      for (let i = 0; i < 0.02 * SR; i++) buf[at + i] += (((i * 7919) % 200) / 100 - 1) * 0.3 * Math.exp(-i / (0.003 * SR));
    }
    expect(names(run(buf, []))).toEqual([]);
    expect(names(run(buf, [60, 72]))).toEqual([]);
  });

  it('still detects a note in moderate noise', () => {
    const sig = render([{ midi: 69, at: 0.3, amplitude: 0.1 }], 1.0, -45);
    expect(names(run(sig, [69]))).toEqual(['A4']);
  });

  it('respects the reporting range', () => {
    const sig = render([{ midi: 48, at: 0.3 }, { midi: 72, at: 0.3 }], 1.0);
    const on = ons(run(sig, [48, 72], { minMidi: 60 }));
    expect(on.map((e) => e.midi)).toEqual([72]);
  });
});

describe('guards', () => {
  it('setIgnoreUntil suppresses notes that start before the given time', () => {
    const sig = render([{ midi: 60, at: 0.3 }, { midi: 67, at: 0.8 }], 1.6);
    const on = ons(run(sig, [60, 67], {}, (d) => d.setIgnoreUntil(600)));
    expect(on.map((e) => e.midi)).toEqual([67]);
  });

  it('a playback guard hides notes the app itself plays', () => {
    const sig = render([{ midi: 64, at: 0.3 }], 1.2);
    const on = ons(run(sig, [64], {}, (d) => d.setPlaybackGuard([64], 900, 280)));
    expect(on).toEqual([]);
  });

  it('a user strike after the guarded app note is still reported', () => {
    const sig = render([{ midi: 64, at: 0.3, amplitude: 0.06 }, { midi: 64, at: 1.0, amplitude: 0.2 }], 2.0);
    const on = ons(run(sig, [64], {}, (d) => d.setPlaybackGuard([64], 700, 280)));
    expect(on.map((e) => e.midi)).toEqual([64]);
    expect(Math.abs(on[0].timeMs - 1000)).toBeLessThan(40);
  });

  it('clearPlaybackGuard and reset restore normal reporting', () => {
    const d = new PitchDetector({ sampleRate: SR });
    d.setExpected([64]);
    d.setPlaybackGuard([64], 5000, 0);
    d.clearPlaybackGuard();
    const ev = feed<DetectorEvent>((b, t) => d.push(b, t), render([{ midi: 64, at: 0.3 }], 1.0), SR);
    expect(names(ev)).toEqual(['E4']);
    d.reset();
    expect(d.activeNotes).toEqual([]);
    const again = feed<DetectorEvent>((b, t) => d.push(b, t), render([{ midi: 64, at: 0.3 }], 1.0), SR, 512, 10000);
    expect(names(again)).toEqual(['E4']);
  });
});

describe('streaming behaviour', () => {
  it('gives the same result for different block sizes', () => {
    const sig = render([{ midi: 60, at: 0.3 }, { midi: 67, at: 0.7 }], 1.4);
    const a = run(sig, [60, 67]);
    const d = new PitchDetector({ sampleRate: SR });
    d.setExpected([60, 67]);
    const b = feed<DetectorEvent>((x, t) => d.push(x, t), sig, SR, 128);
    expect(names(b)).toEqual(names(a));
  });

  it('derives time from the sample count when no timestamp is given', () => {
    const d = new PitchDetector({ sampleRate: SR });
    d.setExpected([60]);
    const sig = synthPianoNote({ midi: 60, sampleRate: SR, lengthSec: 1, startSec: 0.25, amplitude: 0.15 });
    const ev: DetectorEvent[] = [];
    for (let i = 0; i < sig.length; i += 1000) ev.push(...d.push(sig.subarray(i, i + 1000)));
    const on = ons(ev);
    expect(on).toHaveLength(1);
    expect(Math.abs(on[0].timeMs - 250)).toBeLessThan(40);
    expect(d.currentTimeMs()).toBeCloseTo(1000, 0);
  });

  it('ignores NaN samples and keeps working', () => {
    const sig = render([{ midi: 60, at: 0.3 }], 1.0);
    sig[100] = Number.NaN;
    sig[200] = Number.POSITIVE_INFINITY;
    expect(names(run(sig, [60]))).toEqual(['C4']);
  });

  it('exposes level and frame diagnostics', () => {
    const d = new PitchDetector({ sampleRate: SR });
    d.setExpected([60]);
    feed<DetectorEvent>((b, t) => d.push(b, t), render([{ midi: 60, at: 0.1 }], 0.5), SR);
    expect(d.levelDb).toBeGreaterThan(-60);
    expect(d.activeNotes).toEqual([60]);
    expect(d.lastFrame.some((f) => f.midi === 60 && f.verdict === 'report')).toBe(true);
    const info = d.inspect(60);
    expect(info?.verdict).toBe('report');
    expect(info!.snrDb).toBeGreaterThan(10);
    expect(d.inspect(5)).toBeNull();
  });

  it('runs fast enough for real time', () => {
    const sig = render([{ midi: 48, at: 0.1 }, { midi: 64, at: 0.1 }, { midi: 67, at: 0.1 }], 3);
    const d = new PitchDetector({ sampleRate: SR });
    d.setExpected([48, 64, 67]);
    const t0 = performance.now();
    feed<DetectorEvent>((b, t) => d.push(b, t), sig, SR);
    const elapsed = performance.now() - t0;
    // 3 s of audio; generous bound for slow CI machines.
    expect(elapsed).toBeLessThan(1500);
  });
});
