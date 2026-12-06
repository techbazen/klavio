/**
 * Injectable wall clock for the data layer (tests replace it to make dates deterministic).
 */
let clockFn: () => number = () => Date.now();

/** Current time in ms since epoch (overridable via setClock). */
export function now(): number {
  return clockFn();
}

/** Replace the clock (pass null to restore Date.now). Intended for tests. */
export function setClock(fn: (() => number) | null): void {
  clockFn = fn ?? (() => Date.now());
}

/**
 * Timestamp for a new version of a record: the current time, but always strictly greater than
 * the previous version's timestamp. This keeps last-writer-wins correct even when another
 * device with a clock running ahead wrote the previous version.
 */
export function bumpTime(prev?: number | null): number {
  const t = now();
  const p = typeof prev === 'number' && Number.isFinite(prev) ? prev : 0;
  return t > p ? t : p + 1;
}
