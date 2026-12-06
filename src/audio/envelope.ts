/**
 * A pure model of an AudioParam automation timeline (set / linear ramp / exponential ramp),
 * mirrored onto a real AudioParam.
 *
 * Why: to fade or release a voice at an arbitrary (possibly future) time we must know the
 * gain at that moment and cancel later events without creating a discontinuity.
 * `cancelAndHoldAtTime` does this natively but is missing in Firefox and older Safari; this
 * model computes the value with the exact Web Audio formulas, so behaviour is identical in
 * every browser and fully unit-testable.
 */

export interface AutomationTarget {
  setValueAtTime(value: number, time: number): unknown;
  linearRampToValueAtTime(value: number, time: number): unknown;
  exponentialRampToValueAtTime(value: number, time: number): unknown;
  cancelScheduledValues(time: number): unknown;
}

export type EnvEventType = 'set' | 'linear' | 'exp';

export interface EnvEvent {
  readonly type: EnvEventType;
  readonly time: number;
  readonly value: number;
}

/** Smallest magnitude accepted as an exponential ramp target (Web Audio throws on 0). */
const MIN_EXP_VALUE = 1e-7;

export class ParamEnvelope {
  private readonly ev: EnvEvent[] = [];

  /**
   * @param target the AudioParam to drive (null = model only, used in tests)
   * @param initial the param's value before any event (its `.value`)
   */
  constructor(
    private readonly target: AutomationTarget | null,
    private readonly initial = 0,
  ) {}

  get events(): readonly EnvEvent[] {
    return this.ev;
  }

  set(value: number, time: number): void {
    this.insert({ type: 'set', time, value });
    this.target?.setValueAtTime(value, time);
  }

  linear(value: number, time: number): void {
    this.insert({ type: 'linear', time, value });
    this.target?.linearRampToValueAtTime(value, time);
  }

  exp(value: number, time: number): void {
    const v = Math.abs(value) < MIN_EXP_VALUE ? (value < 0 ? -MIN_EXP_VALUE : MIN_EXP_VALUE) : value;
    this.insert({ type: 'exp', time, value: v });
    this.target?.exponentialRampToValueAtTime(v, time);
  }

  /** Value of the param at time t according to the Web Audio automation rules. */
  valueAt(t: number): number {
    const ev = this.ev;
    if (ev.length === 0) return this.initial;
    // Last event with time <= t (events are sorted; equal times keep insertion order).
    let lo = 0;
    let hi = ev.length - 1;
    let i = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (ev[mid].time <= t) {
        i = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (i < 0) return this.initial;
    const prev = ev[i];
    const next = ev[i + 1];
    if (!next || next.type === 'set') return prev.value;
    const span = next.time - prev.time;
    if (span <= 0) return next.value;
    const x = (t - prev.time) / span;
    if (next.type === 'linear') return prev.value + (next.value - prev.value) * x;
    // Exponential: holds V0 when V0 is zero or the signs differ (spec behaviour).
    if (prev.value === 0 || prev.value * next.value < 0) return prev.value;
    return prev.value * Math.pow(next.value / prev.value, x);
  }

  /**
   * Cancel every event at or after `time` while keeping the curve up to `time` intact,
   * then anchor the value at `time`. Afterwards new ramps start from that point.
   * Equivalent to `cancelAndHoldAtTime`. Returns the held value.
   */
  holdAt(time: number): number {
    const v = this.valueAt(time);
    const idx = this.ev.findIndex((e) => e.time >= time);
    const firstCancelled = idx >= 0 ? this.ev[idx] : undefined;
    if (idx >= 0) this.ev.length = idx;
    this.target?.cancelScheduledValues(time);
    // If `time` falls inside a ramp, re-create the part of that ramp up to `time`: the
    // shortened ramp lies exactly on the original curve, so there is no discontinuity.
    if (firstCancelled?.type === 'linear') this.linear(v, time);
    else if (firstCancelled?.type === 'exp' && v !== 0 && this.ev.length > 0 && this.ev[this.ev.length - 1].value * v > 0)
      this.exp(v, time);
    else this.set(v, time);
    return v;
  }

  private insert(e: EnvEvent): void {
    if (!Number.isFinite(e.time) || !Number.isFinite(e.value)) {
      throw new RangeError(`Invalid automation event ${e.type}(${e.value}, ${e.time})`);
    }
    const ev = this.ev;
    let pos = ev.length;
    while (pos > 0 && ev[pos - 1].time > e.time) pos--;
    ev.splice(pos, 0, e);
  }
}
