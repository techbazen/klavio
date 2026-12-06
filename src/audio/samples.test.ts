import { describe, expect, it } from 'vitest';
import {
  MIDDLE_REGISTER,
  RELAXED_SELECT,
  SAMPLE_SLOTS,
  SAMPLE_SLOT_MIDIS,
  chooseVoiceSource,
  copyTrimmed,
  findOnset,
  maxSampleSeconds,
  planSampleTrim,
  playbackRateFor,
  sampleLoadOrder,
  sampleNameToMidi,
  selectSample,
} from './samples';

describe('sample bank layout', () => {
  it('has the 30 Salamander files A0, C/Ds/Fs/A for octaves 1..7, C8', () => {
    expect(SAMPLE_SLOTS).toHaveLength(30);
    expect(SAMPLE_SLOTS[0]).toEqual({ name: 'A0', midi: 21 });
    expect(SAMPLE_SLOTS[29]).toEqual({ name: 'C8', midi: 108 });
    const names = SAMPLE_SLOTS.map((s) => s.name);
    for (let o = 1; o <= 7; o++) for (const n of ['C', 'Ds', 'Fs', 'A']) expect(names).toContain(`${n}${o}`);
    for (let i = 1; i < SAMPLE_SLOT_MIDIS.length; i++) expect(SAMPLE_SLOT_MIDIS[i] - SAMPLE_SLOT_MIDIS[i - 1]).toBe(3);
  });
  it('parses names', () => {
    expect(sampleNameToMidi('C4')).toBe(60);
    expect(sampleNameToMidi('Ds3')).toBe(51);
    expect(sampleNameToMidi('Fs1')).toBe(30);
    expect(sampleNameToMidi('A0')).toBe(21);
    expect(sampleNameToMidi('E4')).toBeNull();
    expect(sampleNameToMidi('C#4')).toBeNull();
  });
});

describe('sampleLoadOrder', () => {
  const { priority, rest } = sampleLoadOrder();
  it('loads exactly the middle register (C3..C6) first, starting at middle C', () => {
    expect(priority[0].name).toBe('C4');
    expect(priority.map((s) => s.name)).toEqual(expect.arrayContaining(['C3', 'C6', 'A4']));
    for (const s of priority) {
      expect(s.midi).toBeGreaterThanOrEqual(MIDDLE_REGISTER.low);
      expect(s.midi).toBeLessThanOrEqual(MIDDLE_REGISTER.high);
    }
    expect(priority).toHaveLength(13);
  });
  it('then works outward, covering every slot exactly once', () => {
    expect(priority.length + rest.length).toBe(30);
    expect(new Set([...priority, ...rest].map((s) => s.name)).size).toBe(30);
    const dist = (m: number) => (m < MIDDLE_REGISTER.low ? MIDDLE_REGISTER.low - m : m - MIDDLE_REGISTER.high);
    for (let i = 1; i < rest.length; i++) expect(dist(rest[i].midi)).toBeGreaterThanOrEqual(dist(rest[i - 1].midi));
    expect(rest[0].name).toBe('A2'); // bass first at equal distance
    expect(rest[rest.length - 1].name).toBe('A0');
  });
});

describe('selectSample', () => {
  const all = SAMPLE_SLOT_MIDIS;
  it('uses the exact sample when available', () => {
    expect(selectSample(60, all)).toEqual({ sampleMidi: 60, semitones: 0, playbackRate: 1 });
  });
  it('prefers a sample at or slightly above the target', () => {
    // 62 (D4): C4 would be +2 up, Ds4 is 1 down -> Ds4
    expect(selectSample(62, all)?.sampleMidi).toBe(63);
    // 61: +1 up from C4 (cost 1.6) beats -2 from Ds4 (cost 2)
    expect(selectSample(61, all)?.sampleMidi).toBe(60);
    expect(selectSample(61, all)?.playbackRate).toBeCloseTo(Math.pow(2, 1 / 12), 12);
  });
  it('avoids extreme up-shifts when a sample above exists', () => {
    // only C4 (60) and A4 (69) available: 64 is +4 from C4 vs -5 from A4 -> A4 (cost 5 < 6.4)
    expect(selectSample(64, [60, 69])?.sampleMidi).toBe(69);
  });
  it('respects the shift limits and returns null when nothing fits', () => {
    expect(selectSample(70, [60])).toBeNull();
    expect(selectSample(50, [60])).toBeNull(); // 10 down > maxDown 6
    expect(selectSample(64, [60])?.sampleMidi).toBe(60); // +4 allowed
    expect(selectSample(65, [60])).toBeNull(); // +5 not allowed
    expect(selectSample(60, [])).toBeNull();
  });
  it('playbackRateFor is 2^(semitones/12)', () => {
    expect(playbackRateFor(72, 60)).toBeCloseTo(2, 12);
    expect(playbackRateFor(48, 60)).toBeCloseTo(0.5, 12);
  });
});

describe('chooseVoiceSource', () => {
  it('prefers a normal sample, then a relaxed shift, then synth', () => {
    expect(chooseVoiceSource(60, SAMPLE_SLOT_MIDIS)).toMatchObject({ kind: 'sample', relaxed: false });
    const middleOnly = sampleLoadOrder().priority.map((s) => s.midi);
    // bass note while only the middle register is loaded: C3 shifted down 10 semitones
    const r = chooseVoiceSource(38, middleOnly);
    expect(r).toMatchObject({ kind: 'sample', relaxed: true });
    if (r.kind === 'sample') expect(r.choice.sampleMidi).toBe(48);
    // far outside any shift range
    expect(chooseVoiceSource(24, middleOnly)).toEqual({ kind: 'synth' });
    expect(chooseVoiceSource(60, [])).toEqual({ kind: 'synth' });
  });
  it('covers every piano key with samples when the full bank is loaded', () => {
    for (let m = 21; m <= 108; m++) expect(chooseVoiceSource(m, SAMPLE_SLOT_MIDIS)).toMatchObject({ relaxed: false });
  });
  it('a single missing sample is bridged by its neighbours without synth', () => {
    const missingC4 = SAMPLE_SLOT_MIDIS.filter((m) => m !== 60);
    for (let m = 21; m <= 108; m++) expect(chooseVoiceSource(m, missingC4).kind).toBe('sample');
  });
  it('relaxed limits stay musical (no more than an octave down / fifth up)', () => {
    expect(RELAXED_SELECT.maxDown).toBeLessThanOrEqual(12);
    expect(RELAXED_SELECT.maxUp).toBeLessThanOrEqual(7);
  });
});

describe('findOnset', () => {
  it('finds the end of the leading silence with a small pre-roll', () => {
    const sr = 1000;
    const a = new Float32Array(200);
    for (let i = 50; i < 200; i++) a[i] = 0.5;
    const onset = findOnset([a], sr, { preRollSec: 0.002 });
    expect(onset).toBeCloseTo(0.048, 6);
  });
  it('uses the earliest onset over all channels', () => {
    const a = new Float32Array(100);
    const b = new Float32Array(100);
    a[40] = 1;
    b[30] = 1;
    expect(findOnset([a, b], 1000, { preRollSec: 0 })).toBeCloseTo(0.03, 6);
  });
  it('returns 0 for silence, empty input or bad rates', () => {
    expect(findOnset([new Float32Array(100)], 1000)).toBe(0);
    expect(findOnset([], 1000)).toBe(0);
    expect(findOnset([new Float32Array(10).fill(1)], 0)).toBe(0);
  });
});

describe('sample trimming', () => {
  it('keeps more seconds in the bass than in the treble', () => {
    expect(maxSampleSeconds(21)).toBe(10);
    expect(maxSampleSeconds(108)).toBe(7);
    expect(maxSampleSeconds(60)).toBeLessThan(10);
    expect(maxSampleSeconds(60)).toBeGreaterThan(7);
  });
  it('truncates long samples with a long fade', () => {
    const sr = 100;
    const plan = planSampleTrim(25 * sr, sr, 0.1, 10);
    expect(plan.startFrame).toBe(10);
    expect(plan.frameCount).toBe(1000);
    expect(plan.fadeFrames).toBe(250); // last quarter
  });
  it('keeps short samples whole (minus onset) with a short fade', () => {
    const sr = 1000;
    const plan = planSampleTrim(4000, sr, 0.01, 7);
    expect(plan.startFrame).toBe(10);
    expect(plan.frameCount).toBe(3990);
    expect(plan.fadeFrames).toBe(20);
  });
  it('never produces an empty or out-of-range plan', () => {
    const p = planSampleTrim(10, 1000, 5, 7);
    expect(p.startFrame).toBe(9);
    expect(p.frameCount).toBe(1);
    expect(p.fadeFrames).toBeLessThanOrEqual(p.frameCount);
  });
  it('copies the planned region and fades to zero', () => {
    const src = new Float32Array(100).fill(1);
    for (let i = 0; i < 10; i++) src[i] = 0;
    const plan = { startFrame: 10, frameCount: 50, fadeFrames: 20 };
    const dst = new Float32Array(50);
    copyTrimmed(src, dst, plan);
    expect(dst[0]).toBe(1);
    expect(dst[29]).toBe(1);
    expect(dst[49]).toBe(0);
    for (let i = 31; i < 50; i++) expect(dst[i]).toBeLessThanOrEqual(dst[i - 1]);
  });
});
