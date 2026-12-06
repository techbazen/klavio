import { describe, expect, it } from 'vitest';
import { VoiceTracker, stealPriority } from './voices';

describe('VoiceTracker', () => {
  it('rejects an invalid polyphony limit', () => {
    expect(() => new VoiceTracker(0)).toThrow(RangeError);
  });

  it('tracks held voices and finds the latest one per pitch', () => {
    const t = new VoiceTracker<string>(8);
    const a = t.add(60, 0, 10, 'a');
    const b = t.add(60, 1, 10, 'b');
    t.add(62, 1, 10, 'c');
    expect(t.heldFor(60)).toBe(b);
    t.markStopping(b, 1.05);
    expect(t.heldFor(60)).toBe(a);
    expect(t.heldFor(64)).toBeUndefined();
  });

  it('moves held voices to sustained and to released', () => {
    const t = new VoiceTracker<null>(8);
    const v = t.add(60, 0, 10, null);
    t.markSustained(v);
    expect(v.state).toBe('sustained');
    expect(t.sustained()).toEqual([v]);
    t.markReleased(v, 2, 2.5);
    expect(v.state).toBe('released');
    expect(v.releaseAt).toBe(2);
    expect(v.end).toBe(2.5);
    expect(t.sustained()).toEqual([]);
  });

  it('never extends a voice end and ignores releases of stopping voices', () => {
    const t = new VoiceTracker<null>(8);
    const v = t.add(60, 0, 3, null);
    t.markReleased(v, 2, 5);
    expect(v.end).toBe(3);
    t.markStopping(v, 2.1);
    t.markReleased(v, 2.5, 2.6);
    expect(v.state).toBe('stopping');
    expect(v.end).toBe(2.1);
  });

  it('prunes silent voices', () => {
    const t = new VoiceTracker<null>(8);
    const a = t.add(60, 0, 1, null);
    t.add(62, 0, 5, null);
    expect(t.prune(1)).toEqual([a]);
    expect(t.size).toBe(1);
    expect(t.prune(1)).toEqual([]);
  });

  it('finds voices of a pitch sounding at a time (for re-strikes)', () => {
    const t = new VoiceTracker<null>(8);
    const a = t.add(60, 0, 2, null);
    t.add(60, 5, 6, null); // future
    const c = t.add(60, 0, 3, null);
    t.markStopping(c, 0.5);
    expect(t.soundingAt(60, 1)).toEqual([a]);
    expect(t.soundingAt(60, 2)).toEqual([]);
  });

  it('steals the oldest voice when the limit is reached', () => {
    const t = new VoiceTracker<number>(4);
    const vs = [0, 1, 2, 3].map((i) => t.add(60 + i, i * 0.1, 100, i));
    expect(t.victimsFor(0.5)).toEqual([vs[0]]);
    expect(t.activeAt(0.5)).toBe(4);
    t.markStopping(vs[0], 0.53);
    t.add(70, 0.5, 100, 4);
    expect(t.activeAt(0.6)).toBe(4);
    expect(t.victimsFor(0.6)).toEqual([vs[1]]);
  });

  it('prefers releasing / sustained voices over held ones and future notes last', () => {
    const t = new VoiceTracker<string>(3);
    const held = t.add(60, 0, 100, 'held');
    const future = t.add(61, 10, 100, 'future');
    const rel = t.add(62, 1, 100, 'rel');
    t.markReleased(rel, 2, 50);
    expect(t.victimsFor(3)).toEqual([rel]);
    t.markStopping(rel, 3.05);
    const sus = t.add(63, 3, 100, 'sus');
    t.markSustained(sus);
    expect(t.victimsFor(4)).toEqual([sus]);
    t.markStopping(sus, 4.05);
    t.add(64, 4, 100, 'x');
    expect(t.victimsFor(5)[0]).toBe(held);
    expect(t.victimsFor(5)).not.toContain(future);
  });

  it('stealPriority classes', () => {
    const t = new VoiceTracker<null>(8);
    const v = t.add(60, 1, 10, null);
    expect(stealPriority(v, 0.5)).toBe(3);
    expect(stealPriority(v, 2)).toBe(2);
    t.markReleased(v, 3, 4);
    expect(stealPriority(v, 2)).toBe(2); // release still in the future
    expect(stealPriority(v, 3.5)).toBe(0);
  });

  it('returns several victims if far over the limit', () => {
    const t = new VoiceTracker<null>(64);
    for (let i = 0; i < 64; i++) t.add(21 + i, i * 0.01, 100, null);
    expect(t.victimsFor(1)).toHaveLength(1);
    expect(t.victimsFor(1)[0].midi).toBe(21);
  });
});
