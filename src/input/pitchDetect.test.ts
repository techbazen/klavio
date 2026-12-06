/**
 * PitchDetector on synthetic piano tones (48 kHz): inharmonic partials, two-stage decay, hammer
 * transient, background noise. Real recorded piano samples are covered by
 * pitchDetect.real.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { midiToName } from '../core/music';
import { PitchDetector, inharmonicityFor, partialFrequency, velocityFromDb, type DetectorEvent, type PitchDetectorOptions } from './pitchDetect';
import { addNoise, addPianoNote, feed, synthPianoNote } from './testSignals';
import { renderClick, renderSfx } from '../audio/synth';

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

describe('review: playback guards for repeated app notes', () => {
  /** Feed the signal; call setPlaybackGuard(at the given feed time) like the player does when it schedules. */
  function runWithGuards(sig: Float32Array, expected: number[], guards: { callAt: number; midi: number; until: number; from?: number }[]) {
    const d = new PitchDetector({ sampleRate: SR });
    d.setExpected(expected);
    const ev: DetectorEvent[] = [];
    let gi = 0;
    for (let i = 0; i < sig.length; i += 512) {
      const t = ((i + 512) * 1000) / SR;
      while (gi < guards.length && t >= guards[gi].callAt) {
        const g = guards[gi++];
        d.setPlaybackGuard([g.midi], g.until, g.from);
      }
      ev.push(...d.push(sig.subarray(i, i + 512), t));
    }
    return ev;
  }

  it('does not report the second and third app strike of the same key as user input', () => {
    // The app plays E4 three times (released after 0.4 s each); the guard is set ~100 ms ahead.
    const sig = render(
      [
        { midi: 64, at: 0.3, holdSec: 0.4 },
        { midi: 64, at: 0.9, holdSec: 0.4 },
        { midi: 64, at: 1.5, holdSec: 0.4 },
      ],
      2.4,
    );
    const ev = runWithGuards(sig, [64], [
      { callAt: 200, midi: 64, until: 850 },
      { callAt: 800, midi: 64, until: 1450 },
      { callAt: 1400, midi: 64, until: 2050 },
    ]);
    expect(names(ev)).toEqual([]);
  });

  it('still reports a strong user strike between two guarded app notes of the same key', () => {
    const sig = render(
      [
        { midi: 64, at: 0.3, amplitude: 0.05, holdSec: 0.3 },
        { midi: 64, at: 1.0, amplitude: 0.2 },
        { midi: 64, at: 1.8, amplitude: 0.05, holdSec: 0.3 },
      ],
      2.6,
    );
    const ev = runWithGuards(sig, [64], [
      { callAt: 200, midi: 64, until: 650, from: 300 },
      { callAt: 1700, midi: 64, until: 2150, from: 1800 },
    ]);
    const on = ons(ev);
    expect(on.map((e) => e.midi)).toEqual([64]);
    expect(Math.abs(on[0].timeMs - 1000)).toBeLessThan(40);
  });
});

describe('review: reset()', () => {
  it('forgets the previous analysis completely', () => {
    const d = new PitchDetector({ sampleRate: SR });
    d.setExpected([60]);
    feed<DetectorEvent>((b, t) => d.push(b, t), render([{ midi: 60, at: 0.1 }], 0.5), SR);
    expect(d.inspect(60)?.verdict).toBe('report');
    d.reset();
    expect(d.inspect(60)).toBeNull();
    expect(d.lastFrame).toEqual([]);
    expect(d.activeNotes).toEqual([]);
    // Same result as a fresh detector for the same input.
    const fresh = new PitchDetector({ sampleRate: SR });
    fresh.setExpected([60]);
    const sig = render([{ midi: 60, at: 0.3 }], 1.0);
    const a = feed<DetectorEvent>((b, t) => d.push(b, t), sig, SR, 512, 0);
    const b = feed<DetectorEvent>((x, t) => fresh.push(x, t), sig, SR, 512, 0);
    expect(a.map((e) => [e.type, e.midi, Math.round(e.timeMs)])).toEqual(b.map((e) => [e.type, e.midi, Math.round(e.timeMs)]));
  });
});

describe('review: repeated notes', () => {
  it('detects every strike of a repeated note (8th notes at 120 bpm, varying touch), C3..C6', () => {
    const failures: string[] = [];
    for (const m of [48, 60, 72, 84]) {
      const gap = 0.25;
      // Released shortly before the next strike; loudness varies by -2..+2 dB.
      const strikes = Array.from({ length: 6 }, (_, i) => ({
        midi: m,
        at: 0.3 + i * gap,
        holdSec: gap * 0.8,
        amplitude: 0.15 * Math.pow(10, (((i * 7) % 5) - 2) / 20),
      }));
      const on = ons(run(render(strikes, 0.3 + 6 * gap + 0.5), [m]));
      const times = on.filter((e) => e.midi === m).map((e) => e.timeMs);
      strikes.forEach((s, i) => {
        if (!times.some((t) => Math.abs(t - s.at * 1000) < 40)) failures.push(`${midiToName(m)} strike ${i + 1} missed`);
      });
      if (times.length > strikes.length) failures.push(`${midiToName(m)} reported ${times.length} times`);
      const extra = on.filter((e) => e.midi !== m);
      if (extra.length) failures.push(`${midiToName(m)} extras ${names(extra)}`);
    }
    expect(failures).toEqual([]);
  });
});

describe('review: short app sounds (metronome clicks, UI taps)', () => {
  function withClicks(base: Float32Array, times: number[], accent: boolean, gain: number): Float32Array {
    const c = renderClick(SR, accent);
    for (const t of times) {
      const at = Math.round(t * SR);
      for (let i = 0; i < c.length && at + i < base.length; i++) base[at + i] += c[i] * gain;
    }
    return base;
  }

  it('does not report metronome clicks as notes (they are pitched near E6 / A#6)', () => {
    const failures: string[] = [];
    const times = Array.from({ length: 8 }, (_, k) => 0.3 + k * 0.45);
    for (const accent of [false, true]) {
      for (const gain of [0.1, 0.3, 0.8]) {
        const sig = withClicks(addNoise(new Float32Array(SR * 4), -66, 2), times, accent, gain);
        for (const exp of [[], [60, 64, 67], [88, 94], [82, 90]]) {
          const on = ons(run(sig, exp));
          if (on.length) failures.push(`${accent ? 'accent' : 'normal'} x${gain} expect[${exp.map(midiToName)}]: ${names(on)}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('does not report the UI tap sound as a note', () => {
    const tap = renderSfx('tap', SR);
    const sig = addNoise(new Float32Array(SR * 2), -66, 4);
    for (const t of [0.3, 0.9, 1.4]) sig.set(tap.map((v, i) => v * 0.5 + sig[Math.round(t * SR) + i]), Math.round(t * SR));
    expect(names(run(sig, []))).toEqual([]);
    expect(names(run(sig, [91, 92]))).toEqual([]);
  });

  it('still detects treble notes played together with the click, and staccato treble notes', () => {
    // E6 struck on the beat together with the click.
    const sig = withClicks(render([{ midi: 88, at: 0.3 }], 1.2), [0.3], false, 0.3);
    const on = ons(run(sig, [88]));
    expect(on.map((e) => e.midi)).toEqual([88]);
    expect(Math.abs(on[0].timeMs - 300)).toBeLessThan(40);
    // Short (staccato) notes in the treble: key held 80 ms.
    for (const m of [76, 84, 88, 96]) {
      const st = ons(run(render([{ midi: m, at: 0.3, holdSec: 0.08 }], 1.0), [m]));
      expect(st.map((e) => e.midi), midiToName(m)).toEqual([m]);
    }
  });

  it('still detects top-octave notes whose loud prompt sound collapses into a weak aftersound', () => {
    // Top-octave strings: a loud "prompt" sound that is gone within ~40 ms, then an aftersound
    // 20 dB lower (the real F#7/A7 samples look like this). A single "has it died away?" look
    // ~60 ms after the onset mistakes that for a click.
    const failures: string[] = [];
    for (const m of [96, 99, 102, 105]) {
      const f = 440 * Math.pow(2, (m - 69) / 12);
      for (const after of [0.1, 0.16]) {
        const buf = new Float32Array(SR);
        const start = Math.round(0.3 * SR);
        for (let i = start; i < buf.length; i++) {
          const t = (i - start) / SR;
          const env = Math.min(1, t / 0.002) * (Math.exp(-t / 0.012) + after * Math.exp(-t / 0.8));
          buf[i] = 0.05 * env * (Math.sin(2 * Math.PI * f * t) + (2 * f < SR / 2 ? 0.4 * Math.sin(2 * Math.PI * 2 * f * t + 1) : 0));
        }
        const on = ons(run(addNoise(buf, -66, m), [m]));
        const ok = on.length === 1 && on[0].midi === m && Math.abs(on[0].timeMs - 300) < 40;
        if (!ok) failures.push(`${midiToName(m)} aftersound ${after}: ${on.map((e) => `${midiToName(e.midi)}@${e.timeMs.toFixed(0)}`).join(' ')}`);
      }
    }
    expect(failures).toEqual([]);
  });
});
