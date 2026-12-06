import { describe, expect, it } from 'vitest';
import { addTone, applyBiquad, applyEdgeFades, biquad, mulberry32, noiseBurst, peakAbs, scaleToPeak } from './dsp';
import { renderImpulseResponse } from './impulse';
import { CLICK_PEAK, SFX_KINDS, SFX_PEAK, pianoWaveHarmonics, renderClick, renderSfx, synthVoiceShape } from './synth';

const SR = 48000;

function allFinite(a: Float32Array): boolean {
  for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) return false;
  return true;
}

function rms(a: Float32Array, from = 0, to = a.length): number {
  let s = 0;
  for (let i = from; i < to; i++) s += a[i] * a[i];
  return Math.sqrt(s / Math.max(1, to - from));
}

/** Dominant frequency via zero crossings of the first `sec` seconds (good enough for pings). */
function zeroCrossingRate(a: Float32Array, sec: number): number {
  const n = Math.min(a.length, Math.round(sec * SR));
  let z = 0;
  for (let i = 1; i < n; i++) if ((a[i - 1] < 0) !== (a[i] < 0)) z++;
  return z / 2 / sec;
}

describe('dsp helpers', () => {
  it('mulberry32 is deterministic and in [0,1)', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    for (let i = 0; i < 1000; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });

  it('lowpass biquad passes DC and attenuates near Nyquist', () => {
    const c = biquad('lowpass', 1000, 0.707, SR);
    const dc = applyBiquad(new Float32Array(2000).fill(1), c);
    expect(dc[1999]).toBeCloseTo(1, 3);
    const alt = new Float32Array(2000);
    for (let i = 0; i < alt.length; i++) alt[i] = i % 2 ? 1 : -1;
    applyBiquad(alt, c);
    expect(rms(alt, 1000)).toBeLessThan(0.01);
  });

  it('highpass biquad blocks DC', () => {
    const out = applyBiquad(new Float32Array(4000).fill(1), biquad('highpass', 500, 0.707, SR));
    expect(Math.abs(out[3999])).toBeLessThan(0.01);
  });

  it('scaleToPeak / edge fades / noise', () => {
    const a = new Float32Array([0.1, -0.5, 0.25]);
    scaleToPeak([a], 1);
    expect(peakAbs(a)).toBeCloseTo(1, 6);
    const silent = new Float32Array(4);
    scaleToPeak([silent], 1);
    expect(peakAbs(silent)).toBe(0);
    const f = new Float32Array(100).fill(1);
    applyEdgeFades(f, 1000, 0.01, 0.01);
    expect(f[0]).toBe(0);
    expect(f[99]).toBe(0);
    expect(f[50]).toBe(1);
    const n = noiseBurst(1000, SR, 0.001, mulberry32(1));
    expect(Math.abs(n[999])).toBeLessThan(Math.exp(-999 / SR / 0.001) + 1e-9);
  });

  it('addTone renders a decaying tone at the requested pitch, skipping partials above Nyquist', () => {
    const out = new Float32Array(SR / 2);
    addTone(out, SR, { start: 0, freq: 1000, amp: 0.5, attack: 0.001, decay: 0.2, length: 0.5, partials: [[1, 1], [40, 1]] });
    expect(allFinite(out)).toBe(true);
    expect(zeroCrossingRate(out, 0.1)).toBeGreaterThan(950);
    expect(zeroCrossingRate(out, 0.1)).toBeLessThan(1050);
    expect(rms(out, 0, 2400)).toBeGreaterThan(rms(out, 19200, 21600));
    expect(Math.abs(out[out.length - 1])).toBeLessThan(1e-3);
  });

  it('addTone clips to the buffer', () => {
    const out = new Float32Array(100);
    addTone(out, SR, { start: 0.001, freq: 440, amp: 1, attack: 0.001, decay: 0.1, length: 10 });
    addTone(out, SR, { start: 10, freq: 440, amp: 1, attack: 0.001, decay: 0.1, length: 1 });
    expect(allFinite(out)).toBe(true);
  });
});

describe('metronome click', () => {
  const accent = renderClick(SR, true);
  const normal = renderClick(SR, false);
  it('is short, finite and normalised', () => {
    for (const c of [accent, normal]) {
      expect(c.length).toBeLessThanOrEqual(Math.round(0.08 * SR));
      expect(allFinite(c)).toBe(true);
      expect(Math.abs(c[c.length - 1])).toBeLessThan(1e-3);
    }
    expect(peakAbs(accent)).toBeCloseTo(CLICK_PEAK.accent, 5);
    expect(peakAbs(normal)).toBeCloseTo(CLICK_PEAK.normal, 5);
  });
  it('accent is louder and higher pitched', () => {
    expect(rms(accent)).toBeGreaterThan(rms(normal));
    expect(zeroCrossingRate(accent, 0.02)).toBeGreaterThan(zeroCrossingRate(normal, 0.02));
  });
  it('is deterministic', () => {
    expect(renderClick(SR, true)).toEqual(accent);
  });
});

describe('ui sfx', () => {
  it.each(SFX_KINDS)('%s is short, finite, quiet and fades out', (kind) => {
    const s = renderSfx(kind, SR);
    expect(s.length).toBeGreaterThan(0);
    expect(s.length / SR).toBeLessThan(1);
    expect(allFinite(s)).toBe(true);
    expect(peakAbs(s)).toBeCloseTo(SFX_PEAK[kind], 5);
    expect(peakAbs(s)).toBeLessThanOrEqual(0.6 + 1e-6);
    expect(Math.abs(s[s.length - 1])).toBeLessThan(1e-3);
  });
  it('tap is the shortest, success is bright, fail is low', () => {
    const tap = renderSfx('tap', SR);
    for (const k of SFX_KINDS) if (k !== 'tap') expect(renderSfx(k, SR).length).toBeGreaterThan(tap.length);
    expect(zeroCrossingRate(renderSfx('fail', SR), 0.15)).toBeLessThan(400);
    expect(zeroCrossingRate(renderSfx('success', SR), 0.05)).toBeGreaterThan(900);
    expect(zeroCrossingRate(renderSfx('star', SR), 0.05)).toBeGreaterThan(2000);
  });
  it('works at 44.1 kHz too', () => {
    for (const k of SFX_KINDS) expect(allFinite(renderSfx(k, 44100))).toBe(true);
  });
  it('rejects unknown kinds', () => {
    expect(() => renderSfx('boom' as never, SR)).toThrow();
  });
});

describe('fallback piano voice', () => {
  it('has a decaying harmonic spectrum without DC', () => {
    const { real, imag } = pianoWaveHarmonics(24);
    expect(real.length).toBe(25);
    expect(imag[0]).toBe(0);
    expect(real.every((x) => x === 0)).toBe(true);
    expect(imag[1]).toBeGreaterThan(imag[5]);
    expect(imag[5]).toBeGreaterThan(imag[20]);
  });
  it('rings longer in the bass than in the treble', () => {
    const bass = synthVoiceShape(21);
    const mid = synthVoiceShape(60);
    const top = synthVoiceShape(108);
    expect(bass.lengthSec).toBeGreaterThan(mid.lengthSec);
    expect(mid.lengthSec).toBeGreaterThan(top.lengthSec);
    expect(bass.fastDecaySec).toBeGreaterThan(top.fastDecaySec);
    for (const s of [bass, mid, top]) {
      expect(s.sustainLevel).toBeGreaterThan(0);
      expect(s.sustainLevel).toBeLessThan(1);
      expect(s.level).toBeGreaterThan(0);
    }
  });
});

describe('impulse response', () => {
  const [l, r] = renderImpulseResponse(SR);
  it('is a short stereo decaying tail', () => {
    expect(l.length).toBe(Math.round(0.9 * SR));
    expect(r.length).toBe(l.length);
    expect(allFinite(l) && allFinite(r)).toBe(true);
    expect(Math.max(peakAbs(l), peakAbs(r))).toBeCloseTo(0.9, 5);
    expect(rms(l, 0, SR * 0.1)).toBeGreaterThan(rms(l, SR * 0.5, SR * 0.6) * 10);
    expect(Math.abs(l[l.length - 1])).toBe(0);
  });
  it('has a pre-delay and decorrelated channels', () => {
    const pre = Math.round(0.004 * SR);
    for (let i = 0; i < pre; i++) expect(l[i]).toBe(0);
    let dot = 0;
    for (let i = 0; i < l.length; i++) dot += l[i] * r[i];
    const corr = dot / (rms(l) * rms(r) * l.length);
    expect(Math.abs(corr)).toBeLessThan(0.3);
  });
  it('is deterministic and validates input', () => {
    const [l2] = renderImpulseResponse(SR);
    expect(l2).toEqual(l);
    expect(() => renderImpulseResponse(0)).toThrow(RangeError);
  });
});
