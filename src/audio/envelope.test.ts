import { describe, expect, it } from 'vitest';
import { ParamEnvelope, type AutomationTarget } from './envelope';

function recorder(): AutomationTarget & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    setValueAtTime: (v, t) => calls.push(`set ${v}@${t}`),
    linearRampToValueAtTime: (v, t) => calls.push(`lin ${v}@${t}`),
    exponentialRampToValueAtTime: (v, t) => calls.push(`exp ${v}@${t}`),
    cancelScheduledValues: (t) => calls.push(`cancel @${t}`),
  };
}

describe('ParamEnvelope.valueAt', () => {
  it('returns the initial value before any event', () => {
    const e = new ParamEnvelope(null, 0.3);
    expect(e.valueAt(5)).toBe(0.3);
    e.set(1, 2);
    expect(e.valueAt(1)).toBe(0.3);
    expect(e.valueAt(2)).toBe(1);
  });
  it('interpolates linear ramps', () => {
    const e = new ParamEnvelope(null);
    e.set(0, 1);
    e.linear(1, 2);
    expect(e.valueAt(1.5)).toBeCloseTo(0.5, 12);
    expect(e.valueAt(2)).toBe(1);
    expect(e.valueAt(10)).toBe(1);
  });
  it('interpolates exponential ramps geometrically', () => {
    const e = new ParamEnvelope(null);
    e.set(1, 0);
    e.exp(0.01, 2);
    expect(e.valueAt(1)).toBeCloseTo(0.1, 12);
    expect(e.valueAt(2)).toBeCloseTo(0.01, 12);
  });
  it('holds V0 for an exponential ramp starting at zero (Web Audio rule)', () => {
    const e = new ParamEnvelope(null);
    e.set(0, 0);
    e.exp(1, 1);
    expect(e.valueAt(0.5)).toBe(0);
  });
  it('replaces non-positive exponential targets by a tiny positive value', () => {
    const t = recorder();
    const e = new ParamEnvelope(t);
    e.set(1, 0);
    e.exp(0, 1);
    expect(t.calls[1]).toBe('exp 1e-7@1');
  });
  it('rejects non-finite times / values', () => {
    const e = new ParamEnvelope(null);
    expect(() => e.set(Number.NaN, 0)).toThrow(RangeError);
    expect(() => e.linear(1, Infinity)).toThrow(RangeError);
  });
});

describe('ParamEnvelope.holdAt', () => {
  it('cuts a linear ramp without a discontinuity and mirrors to the target', () => {
    const t = recorder();
    const e = new ParamEnvelope(t);
    e.set(0, 0);
    e.linear(1, 1);
    const v = e.holdAt(0.25);
    expect(v).toBeCloseTo(0.25, 12);
    expect(e.valueAt(0.1)).toBeCloseTo(0.1, 12); // curve before the cut unchanged
    expect(e.valueAt(0.25)).toBeCloseTo(0.25, 12);
    expect(e.valueAt(0.9)).toBeCloseTo(0.25, 12); // held afterwards
    expect(t.calls).toEqual(['set 0@0', 'lin 1@1', 'cancel @0.25', 'lin 0.25@0.25']);
  });
  it('cuts an exponential ramp on the original curve', () => {
    const e = new ParamEnvelope(null);
    e.set(1, 0);
    e.exp(0.01, 2);
    const v = e.holdAt(1);
    expect(v).toBeCloseTo(0.1, 12);
    expect(e.valueAt(0.5)).toBeCloseTo(Math.pow(0.01, 0.25), 12);
    e.linear(0, 1.04);
    expect(e.valueAt(1.02)).toBeCloseTo(0.05, 12);
  });
  it('holds the current value when nothing is pending', () => {
    const t = recorder();
    const e = new ParamEnvelope(t);
    e.set(0, 0);
    e.linear(0.8, 0.003);
    expect(e.holdAt(1)).toBeCloseTo(0.8, 12);
    expect(t.calls.slice(-2)).toEqual(['cancel @1', 'set 0.8@1']);
  });
  it('cancels a future note entirely (value before the start is the initial 0)', () => {
    const e = new ParamEnvelope(null, 0);
    e.set(0, 5);
    e.linear(1, 5.003);
    expect(e.holdAt(1)).toBe(0);
    e.linear(0, 1.05);
    expect(e.valueAt(5.002)).toBe(0);
    expect(e.events.every((ev) => ev.time <= 1.05)).toBe(true);
  });
  it('supports release-after-release (re-strike during a release tail)', () => {
    const e = new ParamEnvelope(null);
    e.set(0, 0);
    e.linear(1, 0.003);
    e.holdAt(1);
    e.exp(1e-4, 1.6);
    const mid = e.holdAt(1.3);
    expect(mid).toBeGreaterThan(1e-4);
    expect(mid).toBeLessThan(1);
    e.linear(0, 1.34);
    expect(e.valueAt(1.32)).toBeCloseTo(mid / 2, 10);
    expect(e.valueAt(2)).toBe(0);
  });
});
