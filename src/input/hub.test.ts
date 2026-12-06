import { describe, expect, it, vi } from 'vitest';
import type { InputNoteEvent } from '../core/types';
import { SafeEmitter, createInputHub, sanitizeInputEvent } from './hub';

const ev = (type: 'on' | 'off', midi: number, source: InputNoteEvent['source'] = 'touch', timeMs = 1): InputNoteEvent => ({
  type,
  midi,
  velocity: type === 'on' ? 0.8 : 0,
  timeMs,
  source,
});

describe('sanitizeInputEvent', () => {
  it('passes valid events and clamps velocity', () => {
    expect(sanitizeInputEvent({ ...ev('on', 60), velocity: 3 })).toEqual({ ...ev('on', 60), velocity: 1 });
    expect(sanitizeInputEvent({ ...ev('on', 60), velocity: -1 })?.velocity).toBe(0);
  });

  it('rejects malformed events', () => {
    expect(sanitizeInputEvent({ ...ev('on', 60), midi: 60.5 })).toBeNull();
    expect(sanitizeInputEvent({ ...ev('on', 60), midi: 128 })).toBeNull();
    expect(sanitizeInputEvent({ ...ev('on', 60), type: 'press' as 'on' })).toBeNull();
    expect(sanitizeInputEvent({ ...ev('on', 60), source: 'usb' as 'midi' })).toBeNull();
    expect(sanitizeInputEvent(null as unknown as InputNoteEvent)).toBeNull();
  });

  it('fills a missing timestamp and velocity', () => {
    const e = sanitizeInputEvent({ ...ev('on', 60), timeMs: Number.NaN, velocity: undefined as unknown as number }, () => 42);
    expect(e?.timeMs).toBe(42);
    expect(e?.velocity).toBe(0.7);
  });
});

describe('SafeEmitter', () => {
  it('isolates throwing listeners and reports them', () => {
    const errors: unknown[] = [];
    const em = new SafeEmitter<[number]>('test', (err) => errors.push(err));
    const got: number[] = [];
    em.on(() => {
      throw new Error('boom');
    });
    em.on((v) => got.push(v));
    em.emit(5);
    expect(got).toEqual([5]);
    expect(errors).toHaveLength(1);
  });

  it('lets listeners unsubscribe during emit (copy-on-write)', () => {
    const em = new SafeEmitter<[]>('test');
    const calls: string[] = [];
    const offA = em.on(() => {
      calls.push('a');
      offA();
    });
    em.on(() => calls.push('b'));
    em.emit();
    em.emit();
    expect(calls).toEqual(['a', 'b', 'b']);
    expect(em.size).toBe(1);
  });
});

describe('createInputHub', () => {
  it('delivers events to listeners and tracks held notes', () => {
    const hub = createInputHub();
    const got: InputNoteEvent[] = [];
    const off = hub.on((e) => got.push(e));
    hub.emit(ev('on', 60));
    hub.emit(ev('on', 64));
    expect([...hub.held].sort()).toEqual([60, 64]);
    expect(hub.isHeld(60)).toBe(true);
    hub.emit(ev('off', 60));
    expect(hub.isHeld(60)).toBe(false);
    expect(got.map((e) => `${e.type}${e.midi}`)).toEqual(['on60', 'on64', 'off60']);
    off();
    hub.emit(ev('off', 64));
    expect(got).toHaveLength(3);
    expect(hub.listenerCount).toBe(0);
  });

  it('keeps a note held while another source still holds it', () => {
    const hub = createInputHub();
    hub.emit(ev('on', 60, 'midi'));
    hub.emit(ev('on', 60, 'mic'));
    hub.emit(ev('off', 60, 'midi'));
    expect(hub.isHeld(60)).toBe(true);
    expect(hub.heldBy('mic')).toEqual([60]);
    expect(hub.heldBy('midi')).toEqual([]);
    hub.emit(ev('off', 60, 'mic'));
    expect(hub.held.size).toBe(0);
  });

  it("drops 'off' events for notes the source does not hold", () => {
    const hub = createInputHub();
    const got: InputNoteEvent[] = [];
    hub.on((e) => got.push(e));
    hub.emit(ev('off', 60, 'midi'));
    hub.emit(ev('on', 60, 'mic'));
    hub.emit(ev('off', 60, 'midi'));
    expect(got.map((e) => `${e.type}${e.midi}${e.source}`)).toEqual(['on60mic']);
  });

  it('passes re-strikes of held notes through', () => {
    const hub = createInputHub();
    const got: InputNoteEvent[] = [];
    hub.on((e) => got.push(e));
    hub.emit(ev('on', 60, 'mic'));
    hub.emit(ev('on', 60, 'mic'));
    expect(got).toHaveLength(2);
  });

  it('isolates listener errors', () => {
    const onListenerError = vi.fn();
    const hub = createInputHub({ onListenerError });
    const got: number[] = [];
    hub.on(() => {
      throw new Error('bad listener');
    });
    hub.on((e) => got.push(e.midi));
    hub.emit(ev('on', 61));
    expect(got).toEqual([61]);
    expect(onListenerError).toHaveBeenCalledTimes(1);
  });

  it('queues events emitted from inside a listener (ordered, no re-entrancy)', () => {
    const hub = createInputHub();
    const order: string[] = [];
    hub.on((e) => {
      order.push(`a:${e.type}${e.midi}`);
      if (e.type === 'on' && e.midi === 60) hub.emit(ev('on', 67));
    });
    hub.on((e) => order.push(`b:${e.type}${e.midi}`));
    hub.emit(ev('on', 60));
    expect(order).toEqual(['a:on60', 'b:on60', 'a:on67', 'b:on67']);
  });

  it('ignores invalid events', () => {
    const hub = createInputHub();
    const fn = vi.fn();
    hub.on(fn);
    hub.emit({ ...ev('on', 60), midi: -3 });
    expect(fn).not.toHaveBeenCalled();
    expect(() => hub.on(null as unknown as () => void)).toThrow(TypeError);
  });

  it('notifies sustain changes only on change', () => {
    const hub = createInputHub({ now: () => 7 });
    const got: [boolean, number][] = [];
    hub.onSustain((on, t) => got.push([on, t]));
    hub.setSustain(true, 5);
    hub.setSustain(true, 6);
    hub.setSustain(false);
    expect(got).toEqual([
      [true, 5],
      [false, 7],
    ]);
    expect(hub.sustain).toBe(false);
  });

  it('releaseAll releases one source or all sources with regular off events', () => {
    const hub = createInputHub({ now: () => 99 });
    const got: InputNoteEvent[] = [];
    hub.on((e) => got.push(e));
    hub.emit(ev('on', 60, 'midi'));
    hub.emit(ev('on', 62, 'midi'));
    hub.emit(ev('on', 64, 'keyboard'));
    expect(hub.releaseAll('midi')).toBe(2);
    expect(hub.heldBy('midi')).toEqual([]);
    expect([...hub.held]).toEqual([64]);
    expect(hub.releaseAll()).toBe(1);
    expect(hub.held.size).toBe(0);
    const offs = got.filter((e) => e.type === 'off');
    expect(offs.map((e) => [e.midi, e.source, e.timeMs])).toEqual([
      [60, 'midi', 99],
      [62, 'midi', 99],
      [64, 'keyboard', 99],
    ]);
  });
});
