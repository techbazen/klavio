import { describe, expect, it } from 'vitest';
import type { SongProgress } from '../core/types';
import {
  SYNCED_SETTING_KEYS,
  isBetterResult,
  joinProgress,
  mergeBuiltinFlags,
  mergeProgress,
  mergeRecords,
  mergeSettings,
  pickSyncedSettings,
  sameProgress,
} from './merge';

const rec = (id: string, updatedAt: number, extra: Record<string, unknown> = {}) => ({ id, updatedAt, ...extra });

describe('mergeRecords (last-writer-wins)', () => {
  it('handles missing sides', () => {
    expect(mergeRecords(null, null)).toEqual({ value: null, writeLocal: false, pushLocal: false });
    expect(mergeRecords(rec('a', 1), undefined)).toMatchObject({ writeLocal: false, pushLocal: true });
    expect(mergeRecords(undefined, rec('a', 1))).toMatchObject({ writeLocal: true, pushLocal: false });
  });

  it('keeps the newer version', () => {
    const l = rec('a', 10, { title: 'local' });
    const r = rec('a', 20, { title: 'remote' });
    expect(mergeRecords(l, r)).toEqual({ value: r, writeLocal: true, pushLocal: false });
    expect(mergeRecords(r, l)).toEqual({ value: r, writeLocal: false, pushLocal: true });
  });

  it('does nothing on equal timestamps (our own echo)', () => {
    expect(mergeRecords(rec('a', 5), rec('a', 5))).toMatchObject({ writeLocal: false, pushLocal: false });
  });

  it('lets tombstones win or lose like edits', () => {
    const tomb = rec('a', 30, { deleted: true });
    expect(mergeRecords(rec('a', 20), tomb).value).toBe(tomb);
    const edit = rec('a', 40, { deleted: false });
    expect(mergeRecords(tomb, edit).value).toBe(edit);
  });

  it('treats invalid timestamps as 0', () => {
    expect(mergeRecords(rec('a', Number.NaN), rec('a', 1)).writeLocal).toBe(true);
  });
});

const P = (songId: string, best: SongProgress['best'], extra: Partial<SongProgress> = {}): SongProgress => ({
  songId,
  best,
  lastPlayedAt: 0,
  totalPracticeSec: 0,
  playCount: 0,
  updatedAt: 0,
  ...extra,
});

describe('progress merge', () => {
  const r = (score: number, stars: 0 | 1 | 2 | 3 = 1, at = 1) => ({ stars, accuracy: score / 1000, score, at });

  it('ranks results by score, then stars, accuracy, recency', () => {
    expect(isBetterResult(r(10), undefined)).toBe(true);
    expect(isBetterResult(r(10), r(9))).toBe(true);
    expect(isBetterResult(r(9, 3), r(10, 1))).toBe(false);
    expect(isBetterResult(r(10, 3), r(10, 2))).toBe(true);
    expect(isBetterResult(r(10, 2, 5), r(10, 2, 4))).toBe(true);
  });

  it('keeps the best result per step from both devices and max counters', () => {
    const a = P('s', { x: r(500), y: r(100) }, { playCount: 4, totalPracticeSec: 300, lastPlayedAt: 50, updatedAt: 10 });
    const b = P('s', { x: r(400), z: r(900, 3) }, { playCount: 6, totalPracticeSec: 200, lastPlayedAt: 70, updatedAt: 20 });
    const j = joinProgress(a, b);
    expect(j.best).toEqual({ x: r(500), y: r(100), z: r(900, 3) });
    expect(j).toMatchObject({ playCount: 6, totalPracticeSec: 300, lastPlayedAt: 70, updatedAt: 20 });
  });

  it('is commutative, associative and idempotent (devices converge)', () => {
    const a = P('s', { x: r(1), y: r(5) }, { playCount: 1, updatedAt: 1 });
    const b = P('s', { x: r(3) }, { playCount: 2, updatedAt: 2 });
    const c = P('s', { y: r(2), z: r(9) }, { totalPracticeSec: 9, updatedAt: 3 });
    expect(sameProgress(joinProgress(a, b), joinProgress(b, a))).toBe(true);
    expect(sameProgress(joinProgress(joinProgress(a, b), c), joinProgress(a, joinProgress(b, c)))).toBe(true);
    expect(sameProgress(joinProgress(a, a), a)).toBe(true);
  });

  it('reports which side needs updating', () => {
    const local = P('s', { x: r(5) });
    const remote = P('s', { x: r(3), y: r(1) });
    const m = mergeProgress(local, remote);
    expect(m.writeLocal).toBe(true); // gains y
    expect(m.pushLocal).toBe(true); // remote lacks the better x
    const superset = P('s', { x: r(5), y: r(1) });
    expect(mergeProgress(local, superset)).toMatchObject({ writeLocal: true, pushLocal: false });
    expect(mergeProgress(superset, local)).toMatchObject({ writeLocal: false, pushLocal: true });
    expect(mergeProgress(superset, { ...superset, updatedAt: 99 })).toMatchObject({ writeLocal: false, pushLocal: false });
    expect(mergeProgress(null, remote)).toMatchObject({ value: remote, writeLocal: true });
  });

  it('does not alias inputs', () => {
    const a = P('s', { x: r(5) });
    const j = joinProgress(a, P('s', {}));
    j.best.x.score = 0;
    expect(a.best.x.score).toBe(5);
  });
});

describe('built-in flags and settings', () => {
  it('merges built-in flags on their own clock', () => {
    const local = { favorite: true, deleted: false, updatedAt: 10 };
    const remote = { favorite: false, deleted: true, updatedAt: 0 };
    expect(mergeBuiltinFlags(local, remote)).toMatchObject({ value: local, pushLocal: true });
    expect(mergeBuiltinFlags({ ...local, updatedAt: 0 }, { ...remote, updatedAt: 5 })).toMatchObject({ value: { ...remote, updatedAt: 5 }, writeLocal: true });
  });

  it('only syncs the shared settings keys', () => {
    const picked = pickSyncedSettings({ language: 'en', latencyMs: 40, midiInputId: 'x', leftHandColor: '#fff', masterVolume: 0.2 });
    expect(picked).toEqual({ language: 'en', leftHandColor: '#fff' });
    expect(SYNCED_SETTING_KEYS).not.toContain('latencyMs');
    expect(SYNCED_SETTING_KEYS).not.toContain('midiInputId');
  });

  it('merges settings last-writer-wins', () => {
    const l = { values: { language: 'nl' as const }, updatedAt: 5 };
    const r = { values: { language: 'en' as const }, updatedAt: 7 };
    expect(mergeSettings(l, r)).toMatchObject({ value: r, writeLocal: true });
    expect(mergeSettings(l, null)).toMatchObject({ value: l, pushLocal: true });
  });
});
