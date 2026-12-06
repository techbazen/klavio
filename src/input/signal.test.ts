import { describe, expect, it } from 'vitest';
import { HalfbandDecimator, RingBuffer, designHalfband, fromDb, goertzelPower, hannResponse, hannWindow, median, percentile, toDb } from './signal';

describe('RingBuffer', () => {
  it('keeps the newest samples and reads with delay', () => {
    const rb = new RingBuffer(5);
    rb.push([1, 2, 3]);
    const dst = new Float32Array(4);
    rb.readLatest(dst, 4);
    expect([...dst]).toEqual([0, 1, 2, 3]); // missing history reads as 0
    rb.push([4, 5, 6, 7]);
    rb.readLatest(dst, 4);
    expect([...dst]).toEqual([4, 5, 6, 7]);
    rb.readLatest(dst, 3, 1);
    expect([...dst.subarray(0, 3)]).toEqual([4, 5, 6]);
    expect(rb.totalWritten).toBe(7);
    expect(rb.length).toBe(5);
  });

  it('handles pushes larger than the capacity, NaN and clear', () => {
    const rb = new RingBuffer(3);
    rb.push([1, 2, 3, 4, 5, Number.NaN]);
    const dst = new Float64Array(3);
    rb.readLatest(dst, 3);
    expect([...dst]).toEqual([4, 5, 0]);
    expect(rb.totalWritten).toBe(6);
    rb.pushOne(9);
    rb.readLatest(dst, 3);
    expect([...dst]).toEqual([5, 0, 9]);
    rb.clear();
    rb.readLatest(dst, 3);
    expect([...dst]).toEqual([0, 0, 0]);
    expect(() => new RingBuffer(0)).toThrow(RangeError);
  });
});

describe('half-band decimation', () => {
  it('designs a symmetric filter with unit DC gain and zero even taps', () => {
    const h = designHalfband(19);
    expect(h.length).toBe(39);
    expect(h.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    for (let k = 2; k <= 19; k += 2) expect(h[19 + k]).toBe(0);
    for (let k = 0; k < 39; k++) expect(h[k]).toBeCloseTo(h[38 - k], 15);
  });

  it('passes low frequencies, rejects high ones, and has the stated delay', () => {
    const sr = 48000;
    const run = (f: number) => {
      const d = new HalfbandDecimator();
      const n = 8192;
      const x = new Float32Array(n);
      for (let i = 0; i < n; i++) x[i] = Math.sin((2 * Math.PI * f * i) / sr);
      const y = new Float64Array(n / 2 + 1);
      const m = d.process(x, y);
      // Amplitude from the RMS (sample peaks of a decimated sine miss the true peak).
      let sum = 0;
      for (let i = 1000; i < m; i++) sum += y[i] * y[i];
      const peak = Math.sqrt((2 * sum) / (m - 1000));
      return { peak, y, m, delay: d.delay };
    };
    expect(run(2000).peak).toBeCloseTo(1, 2);
    expect(run(9000).peak).toBeCloseTo(1, 2); // 0.375 * output rate: still passband
    expect(run(15000).peak).toBeLessThan(0.001); // stopband (would alias): < -60 dB
    // Delay: a decimated slow sine matches the input delayed by `delay` input samples.
    const { y, delay } = run(500);
    const i = 2000;
    expect(y[i]).toBeCloseTo(Math.sin((2 * Math.PI * 500 * (2 * i - delay)) / sr), 2);
    expect(() => new HalfbandDecimator(18)).toThrow(RangeError);
  });

  it('streams identically regardless of block boundaries', () => {
    const x = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i * 0.37) + Math.cos(i * 0.011));
    const a = new HalfbandDecimator();
    const ya = new Float64Array(600);
    const na = a.process(x, ya);
    const b = new HalfbandDecimator();
    const yb = new Float64Array(600);
    let nb = 0;
    for (let s = 0; s < 1000; s += 37) {
      const tmp = new Float64Array(40);
      const c = b.process(x, tmp, s, Math.min(1000, s + 37));
      yb.set(tmp.subarray(0, c), nb);
      nb += c;
    }
    expect(nb).toBe(na);
    for (let i = 0; i < na; i++) expect(yb[i]).toBeCloseTo(ya[i], 12);
  });
});

describe('spectral helpers', () => {
  it('Goertzel measures the amplitude of a windowed sine', () => {
    const n = 2048;
    const w = hannWindow(n);
    let wsum = 0;
    for (let i = 0; i < n; i++) wsum += w[i];
    const f = 0.05; // cycles per sample
    const x = new Float64Array(n);
    for (let i = 0; i < n; i++) x[i] = 0.3 * Math.sin(2 * Math.PI * f * i + 0.4) * w[i];
    const amp = (2 * Math.sqrt(goertzelPower(x, n, 2 * Math.PI * f))) / wsum;
    expect(amp).toBeCloseTo(0.3, 3);
    // Far from the frequency there is (almost) nothing.
    expect((2 * Math.sqrt(goertzelPower(x, n, 2 * Math.PI * 0.1))) / wsum).toBeLessThan(1e-4);
  });

  it('Hann window and response', () => {
    const w = hannWindow(8);
    expect(w).toBe(hannWindow(8)); // cached
    expect(w[0]).toBeGreaterThan(0);
    expect(hannResponse(0)).toBe(1);
    expect(hannResponse(1)).toBe(0.5);
    expect(hannResponse(-1)).toBe(0.5);
    expect(hannResponse(2)).toBeCloseTo(0, 12);
    expect(hannResponse(0.5)).toBeCloseTo(0.8488, 3);
  });

  it('median / percentile / dB', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBe(0);
    const v = [10, 0, 5];
    expect(percentile(v, 0)).toBe(0);
    expect(percentile(v, 1)).toBe(10);
    expect(percentile(v, 0.25)).toBe(2.5);
    expect(v).toEqual([10, 0, 5]); // not modified
    expect(percentile([1, 2, 3, 100], 0.5, 3)).toBe(2);
    expect(toDb(1)).toBe(0);
    expect(toDb(0)).toBe(-240);
    expect(fromDb(-20)).toBeCloseTo(0.1, 12);
  });
});
