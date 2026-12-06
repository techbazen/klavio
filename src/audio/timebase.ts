/**
 * Mapping between the page clock (performance.now) and the AudioContext clock.
 *
 * The practice engine schedules everything in performance-time seconds (the same clock as
 * input timestamps and requestAnimationFrame). Audio must be scheduled in AudioContext time.
 */

/** The subset of AudioContext used here (keeps the helper testable without Web Audio). */
export interface AudioClockSource {
  readonly currentTime: number;
  getOutputTimestamp?: () => { contextTime?: number; performanceTime?: number };
}

/**
 * If the output-timestamp mapping disagrees with the plain currentTime mapping by more than
 * this, the timestamp is considered stale (e.g. right after a suspend/resume) and ignored.
 * Real output latencies, even over Bluetooth, stay well below this.
 */
const MAX_TIMESTAMP_DIVERGENCE_SEC = 1.0;

function nowSec(): number {
  return (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;
}

/**
 * Convert a performance-time instant (performance.now()/1000 seconds) to AudioContext time.
 *
 * With `getOutputTimestamp()` (Chrome, Firefox, Safari 14.1+) the result is the context time
 * whose sample reaches the speaker at `perfSec`, i.e. output latency is compensated and a note
 * scheduled there is *heard* at perfSec (provided it is scheduled far enough ahead).
 * Fallback: `ctx.currentTime - (performance.now()/1000 - perfSec)`.
 *
 * Results earlier than ctx.currentTime mean "already due": schedule methods clamp to now.
 *
 * @param now optional current performance time in seconds (for tests / batch conversions)
 */
export function perfToAudioTime(ctx: AudioClockSource, perfSec: number, now: number = nowSec()): number {
  const fallback = ctx.currentTime - (now - perfSec);
  if (typeof ctx.getOutputTimestamp !== 'function') return fallback;
  let ts: { contextTime?: number; performanceTime?: number } | undefined;
  try {
    ts = ctx.getOutputTimestamp();
  } catch {
    return fallback;
  }
  const contextTime = ts?.contextTime;
  const performanceTime = ts?.performanceTime;
  // Before the context renders its first quantum both values are 0.
  if (
    typeof contextTime !== 'number' ||
    typeof performanceTime !== 'number' ||
    !Number.isFinite(contextTime) ||
    !Number.isFinite(performanceTime) ||
    contextTime <= 0 ||
    performanceTime <= 0
  ) {
    return fallback;
  }
  const mapped = contextTime + (perfSec - performanceTime / 1000);
  return Math.abs(mapped - fallback) <= MAX_TIMESTAMP_DIVERGENCE_SEC ? mapped : fallback;
}

/**
 * A scheduled note whose audio start time already passed by more than this is dropped
 * (e.g. a backlog after the tab was in the background): a burst of stale notes is worse than
 * a missing one. Smaller lateness (event loop jitter, output-latency compensation of
 * just-in-time events) is absorbed by playing the note right away.
 */
export const NOTE_MAX_LATE_SEC = 0.75;
/** Same for metronome clicks; a late click misleads more than a missing one. */
export const CLICK_MAX_LATE_SEC = 0.25;
/** A late note is shortened to keep its release on time, but never below this. */
export const MIN_LATE_NOTE_SEC = 0.08;

/**
 * Where/how long to play a note that should start at audio time `when` given the current
 * audio time `now`. Returns null when the note is too late to be worth playing.
 */
export function planScheduledNote(
  when: number,
  now: number,
  durationSec: number,
  maxLate: number = NOTE_MAX_LATE_SEC,
): { when: number; durationSec: number } | null {
  if (!Number.isFinite(when) || !Number.isFinite(durationSec)) return null;
  const late = now - when;
  if (late <= 0) return { when, durationSec };
  if (late > maxLate) return null;
  return { when: now, durationSec: Math.max(durationSec - late, Math.min(durationSec, MIN_LATE_NOTE_SEC)) };
}

/** Audio time to play a click due at `when`, or null when it is too late to be useful. */
export function planScheduledClick(when: number, now: number, maxLate: number = CLICK_MAX_LATE_SEC): number | null {
  if (!Number.isFinite(when)) return null;
  if (when >= now) return when;
  return now - when > maxLate ? null : now;
}
