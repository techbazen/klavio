import { describe, expect, it } from 'vitest';
import { assignEndings, expandRepeats, parseEndingNumbers, type RepeatMeasure } from './repeats';

/** Builds measures from a compact spec: f = forward, b<n> = backward n times, e<1,2> = ending start, s = ending stop. */
function build(spec: string[]): RepeatMeasure[] {
  const ms: RepeatMeasure[] = spec.map((s) => ({
    forward: /\bf\b/.test(s),
    backwardTimes: /\bb(\d*)/.test(s) ? parseInt(/\bb(\d*)/.exec(s)![1] || '2', 10) : 0,
    ending: null,
    endingId: null,
  }));
  const starts = spec.map((s) => {
    const m = /\be([\d,]+)/.exec(s);
    return m ? m[1].split(',').map(Number) : null;
  });
  const stops = spec.map((s) => /\bs\b/.test(s));
  assignEndings(ms, starts, stops);
  return ms;
}

describe('expandRepeats', () => {
  it('no repeats: linear', () => {
    expect(expandRepeats(build(['', '', '']))).toEqual([0, 1, 2]);
  });
  it('simple repeat', () => {
    expect(expandRepeats(build(['f', 'b', '']))).toEqual([0, 1, 0, 1, 2]);
  });
  it('repeat back to the start without a forward sign', () => {
    expect(expandRepeats(build(['', 'b', '']))).toEqual([0, 1, 0, 1, 2]);
  });
  it('a second repeat goes back to the end of the first', () => {
    expect(expandRepeats(build(['', 'b', '', 'b']))).toEqual([0, 1, 0, 1, 2, 3, 2, 3]);
  });
  it('consecutive repeated sections', () => {
    expect(expandRepeats(build(['f b', 'f b']))).toEqual([0, 0, 1, 1]);
  });
  it('first and second endings', () => {
    expect(expandRepeats(build(['', 'f', '', 'e1 b s', 'e2 s', '']))).toEqual([0, 1, 2, 3, 1, 2, 4, 5]);
  });
  it('multi-measure endings', () => {
    expect(expandRepeats(build(['f', 'e1', 'b', 'e2', 's', '']))).toEqual([0, 1, 2, 0, 3, 4, 5]);
  });
  it('three endings and endings for several passes', () => {
    expect(expandRepeats(build(['f', 'e1,2 b', 'e3']))).toEqual([0, 1, 0, 1, 0, 2]);
    expect(expandRepeats(build(['f', 'e1 b', 'e2 b', 'e3']))).toEqual([0, 1, 0, 2, 0, 3]);
  });
  it('times="3"', () => {
    expect(expandRepeats(build(['f', 'b3', '']))).toEqual([0, 1, 0, 1, 0, 1, 2]);
  });
  it('a second ending at the very end', () => {
    expect(expandRepeats(build(['', 'e1 b', 'e2']))).toEqual([0, 1, 0, 2]);
  });
  it('is protected against malformed input', () => {
    const ms = build(Array.from({ length: 50 }, () => 'f b16'));
    const order = expandRepeats(ms, 300);
    expect(order.length).toBeLessThanOrEqual(300);
  });
});

describe('parseEndingNumbers', () => {
  it('parses lists and ranges', () => {
    expect(parseEndingNumbers('1')).toEqual([1]);
    expect(parseEndingNumbers('1, 2')).toEqual([1, 2]);
    expect(parseEndingNumbers('1-3')).toEqual([1, 2, 3]);
    expect(parseEndingNumbers('2.')).toEqual([2]);
    expect(parseEndingNumbers('')).toEqual([]);
  });
});
