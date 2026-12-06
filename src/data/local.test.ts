import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SongProgress } from '../core/types';
import { setClock } from './clock';
import { KV_SETTINGS, getDb } from './db';
import {
  applyRemoteBuiltinFlags,
  applyRemoteProgress,
  applyRemoteSession,
  applyRemoteSettings,
  applyRemoteSong,
  countDirty,
  markAllDirty,
  markMissingDirty,
  settleDirty,
} from './local';
import * as repo from './repo';
import { makeSong } from './testUtils';

let t = 10_000;
beforeEach(async () => {
  t = 10_000;
  setClock(() => t);
  await repo.resetLocalData();
});
afterEach(() => setClock(null));

const prog = (best: SongProgress['best'], updatedAt: number, extra: Partial<SongProgress> = {}): SongProgress => ({
  songId: 's',
  best,
  lastPlayedAt: 0,
  totalPracticeSec: 0,
  playCount: 0,
  updatedAt,
  ...extra,
});
const r = (score: number) => ({ stars: 1 as const, accuracy: 0.5, score, at: 1 });

describe('applying remote records', () => {
  it('stamps a merged progress record newer than the cloud copy', async () => {
    await getDb().progress.put({ ...prog({ x: r(5) }, 100), dirty: 1 });
    const res = await applyRemoteProgress(prog({ x: r(3) }, 200));
    expect(res).toEqual({ changed: false, needsPush: true });
    const local = (await getDb().progress.get('s'))!;
    expect(local.updatedAt).toBeGreaterThan(200);
    expect(local.dirty).toBe(1);
    expect(local.best.x.score).toBe(5);
  });

  it('clears the dirty flag when the cloud already has everything', async () => {
    await getDb().progress.put({ ...prog({ x: r(5) }, 100), dirty: 1 });
    const res = await applyRemoteProgress(prog({ x: r(5), y: r(1) }, 300));
    expect(res).toEqual({ changed: true, needsPush: false });
    expect(await getDb().progress.get('s')).toMatchObject({ dirty: 0, updatedAt: 300 });
  });

  it('applies newer songs and tombstones, ignores older ones', async () => {
    await repo.saveSong(makeSong('a', { title: 'mine' }));
    const at = (await repo.getSong('a'))!.updatedAt;
    expect(await applyRemoteSong({ kind: 'song', song: makeSong('a', { title: 'old', updatedAt: at - 1 }) })).toEqual({ changed: false, needsPush: true });
    expect(await applyRemoteSong({ kind: 'song', song: makeSong('a', { title: 'new', updatedAt: at + 1 }) })).toEqual({ changed: true, needsPush: false });
    expect((await repo.getSong('a'))!.title).toBe('new');
    expect((await getDb().songs.get('a'))!.dirty).toBe(0);
    expect(await applyRemoteSong({ kind: 'tombstone', id: 'a', updatedAt: at + 2 })).toEqual({ changed: true, needsPush: false });
    expect(await repo.getSong('a')).toBeNull();
    // tombstone for a song we never had is ignored
    expect(await applyRemoteSong({ kind: 'tombstone', id: 'zz', updatedAt: 1 })).toEqual({ changed: false, needsPush: false });
    expect(await getDb().songs.get('zz')).toBeUndefined();
  });

  it('never replaces a built-in song with a remote user song of the same id', async () => {
    await repo.ensureBuiltinSongs(() => [makeSong('b', { source: 'builtin' })]);
    expect(await applyRemoteSong({ kind: 'song', song: makeSong('b', { title: 'evil', updatedAt: 9e12 }) })).toEqual({ changed: false, needsPush: false });
    expect((await repo.getSong('b'))!.source).toBe('builtin');
    expect(await applyRemoteBuiltinFlags('b', { favorite: true, deleted: false, updatedAt: 5 })).toEqual({ changed: true, needsPush: false });
    expect((await repo.getSong('b'))!.favorite).toBe(true);
  });

  it('applies sessions last-writer-wins', async () => {
    const s = { id: 'x', songId: 's', startedAt: 1, durationSec: 10, mode: 'learn' as const, hands: 'both' as const, speed: 1, accuracy: 1, notesHit: 1, notesTotal: 1, updatedAt: 50 };
    expect(await applyRemoteSession(s)).toEqual({ changed: true, needsPush: false });
    expect(await applyRemoteSession({ ...s, durationSec: 99, updatedAt: 40 })).toEqual({ changed: false, needsPush: true });
    expect((await repo.listSessions())[0].durationSec).toBe(10);
  });

  it('applies settings only when newer, keeping device-specific values', async () => {
    t = 500;
    await repo.saveSettings({ dailyGoalMin: 15, latencyMs: 20 });
    expect(await applyRemoteSettings({ values: { language: 'en' }, updatedAt: 400 })).toEqual({ changed: false, needsPush: true });
    expect(await applyRemoteSettings({ values: { language: 'en', dailyGoalMin: 30, latencyMs: 99 } as never, updatedAt: 600 })).toEqual({ changed: true, needsPush: false });
    expect(await repo.getSettings()).toMatchObject({ language: 'en', dailyGoalMin: 30, latencyMs: 20 });
    expect((await getDb().kv.get(KV_SETTINGS))!.dirty).toBe(0);
  });
});

describe('dirty bookkeeping', () => {
  it('settles only the uploaded version', async () => {
    await repo.saveSong(makeSong('a'));
    const rev = (await getDb().songs.get('a'))!.rev;
    await repo.toggleFavorite('a'); // new version while "uploading"
    await settleDirty('songs', 'a', rev, 0);
    expect((await getDb().songs.get('a'))!.dirty).toBe(1);
    await settleDirty('songs', 'a', (await getDb().songs.get('a'))!.rev, 0);
    expect((await getDb().songs.get('a'))!.dirty).toBe(0);
    expect(await countDirty()).toBe(0);
  });

  it('marks everything (but untouched built-ins) for upload, and records missing in the cloud', async () => {
    await repo.saveSong(makeSong('u'));
    await repo.ensureBuiltinSongs(() => [makeSong('b', { source: 'builtin' })]);
    await repo.addPracticeTime('u', 5);
    await getDb().songs.update('u', { dirty: 0 });
    await getDb().progress.update('u', { dirty: 0 });
    await markAllDirty();
    expect((await getDb().songs.get('u'))!.dirty).toBe(1);
    expect((await getDb().songs.get('b'))!.dirty).toBe(0);
    expect((await getDb().progress.get('u'))!.dirty).toBe(1);

    await getDb().songs.update('u', { dirty: 0 });
    expect(await markMissingDirty('songs', new Set(['u']))).toBe(0);
    expect(await markMissingDirty('songs', new Set())).toBe(1);
  });
});
