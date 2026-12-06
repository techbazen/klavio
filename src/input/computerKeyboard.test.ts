// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InputNoteEvent } from '../core/types';
import {
  KEY_ROW,
  MAX_OCTAVE_SHIFT,
  MIN_OCTAVE_SHIFT,
  attachComputerKeyboard,
  clampOctaveShift,
  computerKeyToMidi,
  isTypingTarget,
  type ComputerKeyboardHandle,
} from './computerKeyboard';
import { createInputHub } from './hub';

function key(type: 'keydown' | 'keyup', code: string, init: KeyboardEventInit = {}, target: EventTarget = window) {
  const e = new KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
}

let detach: ComputerKeyboardHandle | null = null;
afterEach(() => {
  detach?.();
  detach = null;
  document.body.innerHTML = '';
});

function setup(opts: Parameters<typeof attachComputerKeyboard>[1] = {}) {
  const hub = createInputHub();
  const events: InputNoteEvent[] = [];
  hub.on((e) => events.push(e));
  detach = attachComputerKeyboard(hub, { now: () => 500, ...opts });
  return { hub, events, handle: detach };
}

describe('computerKeyToMidi', () => {
  it('maps the home row from A = C4 to ; = E5', () => {
    expect(computerKeyToMidi('KeyA')).toBe(60);
    expect(computerKeyToMidi('KeyW')).toBe(61);
    expect(computerKeyToMidi('KeyK')).toBe(72);
    expect(computerKeyToMidi('Semicolon')).toBe(76);
    expect(KEY_ROW).toHaveLength(17);
  });

  it('applies octave shifts and rejects other keys', () => {
    expect(computerKeyToMidi('KeyA', -1)).toBe(48);
    expect(computerKeyToMidi('KeyA', 2)).toBe(84);
    expect(computerKeyToMidi('KeyQ')).toBeNull();
    expect(computerKeyToMidi('Space')).toBeNull();
  });

  it('keeps every mapped note on the piano for all allowed shifts', () => {
    for (let s = MIN_OCTAVE_SHIFT; s <= MAX_OCTAVE_SHIFT; s++) {
      for (const code of KEY_ROW) {
        const m = computerKeyToMidi(code, s);
        expect(m).not.toBeNull();
        expect(m!).toBeGreaterThanOrEqual(21);
        expect(m!).toBeLessThanOrEqual(108);
      }
    }
    expect(clampOctaveShift(10)).toBe(MAX_OCTAVE_SHIFT);
    expect(clampOctaveShift(-10)).toBe(MIN_OCTAVE_SHIFT);
    expect(clampOctaveShift(Number.NaN)).toBe(0);
  });
});

describe('isTypingTarget', () => {
  it('detects text fields but not buttons', () => {
    const text = document.createElement('input');
    const range = document.createElement('input');
    range.type = 'range';
    const area = document.createElement('textarea');
    const button = document.createElement('button');
    const div = document.createElement('div');
    expect(isTypingTarget(text)).toBe(true);
    expect(isTypingTarget(area)).toBe(true);
    expect(isTypingTarget(range)).toBe(false);
    expect(isTypingTarget(button)).toBe(false);
    expect(isTypingTarget(div)).toBe(false);
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe('attachComputerKeyboard', () => {
  it('emits note on/off with source keyboard', () => {
    const { events, hub } = setup();
    key('keydown', 'KeyA');
    expect(hub.isHeld(60)).toBe(true);
    key('keyup', 'KeyA');
    expect(events.map((e) => [e.type, e.midi, e.source])).toEqual([
      ['on', 60, 'keyboard'],
      ['off', 60, 'keyboard'],
    ]);
    expect(events[0].velocity).toBeCloseTo(0.8);
  });

  it('ignores auto-repeat and repeated keydowns', () => {
    const { events } = setup();
    key('keydown', 'KeyS');
    key('keydown', 'KeyS', { repeat: true });
    key('keydown', 'KeyS');
    expect(events).toHaveLength(1);
  });

  it('changes octave with Z / X and keeps the started note for the key-up', () => {
    const onOctaveChange = vi.fn();
    const { events, handle } = setup({ onOctaveChange });
    key('keydown', 'KeyA');
    key('keydown', 'KeyX');
    expect(handle.octaveShift).toBe(1);
    expect(onOctaveChange).toHaveBeenCalledWith(1);
    key('keyup', 'KeyA'); // releases C4, not C5
    key('keydown', 'KeyA');
    key('keydown', 'KeyZ');
    key('keydown', 'KeyZ');
    expect(handle.octaveShift).toBe(-1);
    expect(events.map((e) => `${e.type}${e.midi}`)).toEqual(['on60', 'off60', 'on72']);
  });

  it('clamps the octave shift', () => {
    const { handle } = setup({ octaveShift: MAX_OCTAVE_SHIFT });
    key('keydown', 'KeyX');
    expect(handle.octaveShift).toBe(MAX_OCTAVE_SHIFT);
    handle.setOctaveShift(-99);
    expect(handle.octaveShift).toBe(MIN_OCTAVE_SHIFT);
  });

  it('ignores keys typed in form fields and with modifiers', () => {
    const { events } = setup();
    const input = document.createElement('input');
    document.body.appendChild(input);
    key('keydown', 'KeyA', {}, input);
    key('keydown', 'KeyS', { ctrlKey: true });
    key('keydown', 'KeyD', { metaKey: true });
    expect(events).toHaveLength(0);
  });

  it('prevents default for handled keys only', () => {
    setup();
    expect(key('keydown', 'KeyA').defaultPrevented).toBe(true);
    expect(key('keydown', 'KeyQ').defaultPrevented).toBe(false);
  });

  it('releases held notes on blur, on hidden page and on detach', () => {
    const { hub, handle } = setup();
    key('keydown', 'KeyA');
    key('keydown', 'KeyD');
    expect(handle.heldNotes).toEqual([60, 64]);
    window.dispatchEvent(new Event('blur'));
    expect(hub.held.size).toBe(0);

    key('keydown', 'KeyF');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(hub.held.size).toBe(0);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });

    key('keydown', 'KeyG');
    handle();
    expect(hub.held.size).toBe(0);
    key('keydown', 'KeyH');
    expect(hub.held.size).toBe(0);
    handle(); // idempotent
  });

  it('uses the event timestamp when plausible', () => {
    const { events } = setup({ now: () => 1000 });
    const e = new KeyboardEvent('keydown', { code: 'KeyA', cancelable: true });
    Object.defineProperty(e, 'timeStamp', { value: 990 });
    window.dispatchEvent(e);
    expect(events[0].timeMs).toBe(990);
  });

  it('works on a custom target', () => {
    const hub = createInputHub();
    const events: InputNoteEvent[] = [];
    hub.on((e) => events.push(e));
    const el = document.createElement('div');
    detach = attachComputerKeyboard(hub, { target: el, velocity: 2 });
    key('keydown', 'KeyA', {}, el);
    expect(events[0].velocity).toBe(1);
  });
});
