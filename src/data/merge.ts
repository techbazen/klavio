/**
 * Pure conflict-resolution rules for two-way sync (no Dexie/Firebase dependencies).
 *
 *  - Songs, sessions, settings: last-writer-wins on `updatedAt`. Deletes are tombstones
 *    (`deleted: true` + newer updatedAt), so they win/lose like any other edit.
 *  - Progress: a join (merge) instead of plain LWW, so practising on two devices never loses a
 *    best result: per step the best score wins; counters take the maximum. The join is
 *    commutative, associative and idempotent, so all devices converge to the same value.
 *  - Built-in songs only sync their user flags (favorite/deleted), LWW on the flags' own clock.
 */
import type { AppSettings, SongProgress, StepResult } from '../core/types';

export interface MergeResult<T> {
  /** The record both sides should end up with (null only when both are missing). */
  value: T | null;
  /** Local storage must be updated to `value`. */
  writeLocal: boolean;
  /** The remote copy is missing or out of date and `value` must be uploaded. */
  pushLocal: boolean;
}

/**
 * Last-writer-wins on `updatedAt`. Ties keep the local copy and change nothing (an echo of our
 * own upload has the same timestamp). Missing or non-numeric timestamps count as 0.
 */
export function mergeRecords<T extends { updatedAt: number }>(
  local: T | null | undefined,
  remote: T | null | undefined,
): MergeResult<T> {
  if (!local && !remote) return { value: null, writeLocal: false, pushLocal: false };
  if (!remote) return { value: local!, writeLocal: false, pushLocal: true };
  if (!local) return { value: remote, writeLocal: true, pushLocal: false };
  const lt = ts(local.updatedAt);
  const rt = ts(remote.updatedAt);
  if (rt > lt) return { value: remote, writeLocal: true, pushLocal: false };
  if (lt > rt) return { value: local, writeLocal: false, pushLocal: true };
  return { value: local, writeLocal: false, pushLocal: false };
}

function ts(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

// ------------------------------------------------------------------ progress

/** True when `a` is a better result than `b` (score, then stars, then accuracy, then newer). */
export function isBetterResult(a: StepResult, b: StepResult | undefined): boolean {
  if (!b) return true;
  if (a.score !== b.score) return a.score > b.score;
  if (a.stars !== b.stars) return a.stars > b.stars;
  if (a.accuracy !== b.accuracy) return a.accuracy > b.accuracy;
  return a.at > b.at;
}

function sameResult(a: StepResult | undefined, b: StepResult | undefined): boolean {
  if (!a || !b) return a === b;
  return a.stars === b.stars && a.accuracy === b.accuracy && a.score === b.score && a.at === b.at;
}

/** Content equality of two progress records (ignores updatedAt, which is only a version stamp). */
export function sameProgress(a: SongProgress, b: SongProgress): boolean {
  if (
    a.songId !== b.songId ||
    a.lastPlayedAt !== b.lastPlayedAt ||
    a.totalPracticeSec !== b.totalPracticeSec ||
    a.playCount !== b.playCount
  )
    return false;
  const ak = Object.keys(a.best ?? {});
  const bk = Object.keys(b.best ?? {});
  if (ak.length !== bk.length) return false;
  for (const k of ak) if (!sameResult(a.best[k], b.best?.[k])) return false;
  return true;
}

/** Join of two progress records (see module doc). */
export function joinProgress(a: SongProgress, b: SongProgress): SongProgress {
  const best: Record<string, StepResult> = {};
  for (const src of [a.best ?? {}, b.best ?? {}]) {
    for (const [k, r] of Object.entries(src)) {
      if (!r) continue;
      if (isBetterResult(r, best[k])) best[k] = { stars: r.stars, accuracy: r.accuracy, score: r.score, at: r.at };
    }
  }
  return {
    songId: a.songId,
    best,
    lastPlayedAt: Math.max(ts(a.lastPlayedAt), ts(b.lastPlayedAt)),
    totalPracticeSec: Math.max(ts(a.totalPracticeSec), ts(b.totalPracticeSec)),
    playCount: Math.max(ts(a.playCount), ts(b.playCount)),
    updatedAt: Math.max(ts(a.updatedAt), ts(b.updatedAt)),
  };
}

/**
 * Merge two progress records. `value.updatedAt` is the max of both; when `pushLocal` is true the
 * caller should stamp the merged record with a fresh (bumped) updatedAt before storing/uploading
 * it, so the new version is distinguishable from both inputs.
 */
export function mergeProgress(
  local: SongProgress | null | undefined,
  remote: SongProgress | null | undefined,
): MergeResult<SongProgress> {
  if (!local || !remote) return mergeRecords(local, remote);
  const value = joinProgress(local, remote);
  return { value, writeLocal: !sameProgress(value, local), pushLocal: !sameProgress(value, remote) };
}

// ------------------------------------------------------------------ built-in song flags

export interface BuiltinFlags {
  favorite: boolean;
  deleted: boolean;
  /** Time of the last user change of these flags (0 = never changed). */
  updatedAt: number;
}

export function mergeBuiltinFlags(
  local: BuiltinFlags | null | undefined,
  remote: BuiltinFlags | null | undefined,
): MergeResult<BuiltinFlags> {
  return mergeRecords(local, remote);
}

// ------------------------------------------------------------------ settings

/**
 * Settings that follow the user across devices. Everything else (MIDI device, latency, input
 * mode, microphone sensitivity, volumes, onboarding state) is specific to one device.
 */
export const SYNCED_SETTING_KEYS = [
  'language',
  'noteNames',
  'showFingers',
  'keyboardLabels',
  'defaultView',
  'rightHandColor',
  'leftHandColor',
  'dailyGoalMin',
  'reduceMotion',
] as const satisfies readonly (keyof AppSettings)[];

export type SyncedSettings = Partial<Pick<AppSettings, (typeof SYNCED_SETTING_KEYS)[number]>>;

/** Only the synced keys of a settings object (unknown/undefined values dropped). */
export function pickSyncedSettings(s: Partial<AppSettings>): SyncedSettings {
  const out: Record<string, unknown> = {};
  for (const k of SYNCED_SETTING_KEYS) if (s[k] !== undefined) out[k] = s[k];
  return out as SyncedSettings;
}

export interface SettingsVersion {
  values: SyncedSettings;
  updatedAt: number;
}

export function mergeSettings(
  local: SettingsVersion | null | undefined,
  remote: SettingsVersion | null | undefined,
): MergeResult<SettingsVersion> {
  return mergeRecords(local, remote);
}
