import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type NoteEvent, type PracticeSessionLog } from '../core/types';
import { setClock } from './clock';
import { KV_BUILTIN_FLAGS, KV_SETTINGS, getDb } from './db';
import type { DataChange } from './events';
import * as repo from './repo';
import { makeNotes, makeSong } from './testUtils';

let t = 1_000_000;
beforeEach(async () => {
  t = 1_000_000;
  setClock(() => t);
  await repo.resetLocalData();
});
afterEach(() => setClock(null));

const tick = (ms = 1000) => {
  t += ms;
};

describe('songs', () => {
  it('saves and reads a song losslessly', async () => {
    const song = makeSong('a', { notes: makeNotes(500, 3), originalFileName: 'a.mid', notesText: 'x' });
    const saved = await repo.saveSong(song);
    expect(saved.updatedAt).toBe(t);
    const got = await repo.getSong('a');
    expect(got).toEqual({ ...song, updatedAt: t, createdAt: 1, favorite: false, deleted: false });
    expect(got!.notes).toEqual(song.notes);
  });

  it('stores notes packed and returns the same cached object for repeated reads', async () => {
    await repo.saveSong(makeSong('a'));
    const rec = await getDb().songs.get('a');
    expect(rec!.notesPacked).toBeDefined();
    expect(rec!.notesRaw).toBeUndefined();
    expect('dirty' in (await repo.getSong('a'))!).toBe(false);
    const a1 = await repo.getSong('a');
    const a2 = await repo.getSong('a');
    expect(a1).toBe(a2);
    const [l1] = await repo.listSongs();
    expect(l1).toBe(a1);
  });

  it('falls back to raw storage for notes with unknown fields or non-index ids', async () => {
    const odd = [
      { id: 0, midi: 60, start: 0, dur: 1, vel: 0.5, hand: 'R', tie: true },
      { id: 7, midi: 62, start: 1, dur: 1, vel: 0.5, hand: 'L' },
    ] as unknown as NoteEvent[];
    await repo.saveSong(makeSong('odd', { notes: odd }));
    const rec = await getDb().songs.get('odd');
    expect(rec!.notesRaw).toBeDefined();
    expect((await repo.getSong('odd'))!.notes).toEqual(odd);
  });

  it('keeps exact floating point note values', async () => {
    const notes: NoteEvent[] = [{ id: 0, midi: 60, start: 1 / 3, dur: Math.PI, vel: 0.123456789, hand: 'R', finger: 5 }];
    await repo.saveSong(makeSong('f', { notes }));
    expect((await repo.getSong('f'))!.notes).toEqual(notes);
  });

  it('lists songs newest first and hides deleted ones', async () => {
    await repo.saveSong(makeSong('a', { title: 'A' }));
    tick();
    await repo.saveSong(makeSong('b', { title: 'B' }));
    tick();
    await repo.saveSong(makeSong('c', { title: 'C' }));
    tick();
    await repo.deleteSong('b');
    expect((await repo.listSongs()).map((s) => s.id)).toEqual(['c', 'a']);
    expect(await repo.getSong('b')).toBeNull();
    // tombstone kept for sync, notes dropped
    const tomb = await getDb().songs.get('b');
    expect(tomb).toMatchObject({ deleted: true, dirty: 1, updatedAt: t });
    expect(tomb!.notesPacked!.n).toBe(0);
  });

  it('saving a deleted song restores it', async () => {
    const s = makeSong('a');
    await repo.saveSong(s);
    tick();
    await repo.deleteSong('a');
    tick();
    await repo.saveSong(s);
    expect((await repo.getSong('a'))!.notes.length).toBe(s.notes.length);
  });

  it('keeps createdAt, bumps updatedAt monotonically even if the clock goes back', async () => {
    t = 5000;
    await repo.saveSong(makeSong('a', { createdAt: 0 }));
    expect((await repo.getSong('a'))!.createdAt).toBe(5000);
    t = 100; // clock jumped back
    const s2 = await repo.saveSong(makeSong('a', { title: 'new' }));
    expect(s2.updatedAt).toBe(5001);
    expect(s2.createdAt).toBe(5000);
  });

  it('toggles favorites and marks records dirty', async () => {
    await repo.saveSong(makeSong('a'));
    await getDb().songs.update('a', { dirty: 0 });
    tick();
    expect(await repo.toggleFavorite('a')).toBe(true);
    expect((await repo.getSong('a'))!.favorite).toBe(true);
    expect((await getDb().songs.get('a'))!.dirty).toBe(1);
    expect(await repo.toggleFavorite('a')).toBe(false);
    await expect(repo.toggleFavorite('missing')).rejects.toThrow(/not found/);
  });

  it('validates input', async () => {
    await expect(repo.saveSong({ ...makeSong('x'), id: '' })).rejects.toThrow(TypeError);
    await expect(repo.saveSong({ ...makeSong('x'), notes: null as unknown as NoteEvent[] })).rejects.toThrow(TypeError);
    expect(await repo.getSong('')).toBeNull();
  });

  it('notifies subscribers', async () => {
    const seen: DataChange[] = [];
    const unsub = repo.subscribe((c) => seen.push(c));
    await repo.saveSong(makeSong('a'));
    await repo.toggleFavorite('a');
    await repo.recordStepResult('a', 'all:both:learn', { stars: 1, accuracy: 0.6, score: 10, at: t });
    await repo.saveSettings({ language: 'en' });
    unsub();
    await repo.deleteSong('a');
    expect(seen.map((c) => `${c.table}:${c.id}:${c.origin}`)).toEqual([
      'songs:a:local',
      'songs:a:local',
      'progress:a:local',
      'settings:settings:local',
    ]);
  });
});

describe('progress', () => {
  it('returns null for unknown songs', async () => {
    expect(await repo.getProgress('nope')).toBeNull();
  });

  it('keeps the best result per step and counts plays', async () => {
    await repo.recordStepResult('s', 'all:both:learn', { stars: 2, accuracy: 0.8, score: 800, at: 10 });
    await repo.recordStepResult('s', 'all:both:learn', { stars: 1, accuracy: 0.7, score: 600, at: 20 });
    await repo.recordStepResult('s', 'sec1:R:play', { stars: 3, accuracy: 1, score: 1000, at: 30 });
    tick();
    const p = await repo.recordStepResult('s', 'all:both:learn', { stars: 3, accuracy: 0.95, score: 950, at: 40 });
    expect(p.best['all:both:learn']).toEqual({ stars: 3, accuracy: 0.95, score: 950, at: 40 });
    expect(p.best['sec1:R:play'].score).toBe(1000);
    expect(p.playCount).toBe(4);
    expect(p.lastPlayedAt).toBe(40);
    expect(await repo.getProgress('s')).toEqual(p);
    expect((await getDb().progress.get('s'))!.dirty).toBe(1);
  });

  it('sanitises step results', async () => {
    const p = await repo.recordStepResult('s', 'k', { stars: 9 as 3, accuracy: 4, score: Number.NaN, at: 0 });
    expect(p.best.k).toEqual({ stars: 3, accuracy: 1, score: 0, at: t });
    await expect(repo.recordStepResult('s', '', { stars: 1, accuracy: 1, score: 1, at: 1 })).rejects.toThrow();
  });

  it('adds practice time', async () => {
    await repo.addPracticeTime('s', 30.5);
    tick();
    const p = await repo.addPracticeTime('s', 60);
    expect(p.totalPracticeSec).toBe(90.5);
    expect(p.lastPlayedAt).toBe(t);
    expect(p.playCount).toBe(0);
    // invalid amounts are ignored
    expect((await repo.addPracticeTime('s', -5)).totalPracticeSec).toBe(90.5);
    expect((await repo.addPracticeTime('s', Number.NaN)).totalPracticeSec).toBe(90.5);
    expect((await repo.addPracticeTime('new', 0)).totalPracticeSec).toBe(0);
  });

  it('lists all progress', async () => {
    await repo.addPracticeTime('a', 1);
    await repo.addPracticeTime('b', 1);
    expect((await repo.listProgress()).map((p) => p.songId).sort()).toEqual(['a', 'b']);
  });
});

describe('sessions', () => {
  const log = (id: string, startedAt: number, durationSec = 60): PracticeSessionLog => ({
    id,
    songId: 's',
    startedAt,
    durationSec,
    mode: 'learn',
    hands: 'both',
    speed: 1,
    accuracy: 0.9,
    notesHit: 9,
    notesTotal: 10,
    updatedAt: 0,
  });

  it('logs, updates and lists sessions oldest first', async () => {
    await repo.logSession(log('b', 200));
    await repo.logSession(log('a', 100));
    tick();
    const upd = await repo.logSession(log('b', 200, 90));
    expect(upd.durationSec).toBe(90);
    expect(upd.updatedAt).toBe(t);
    expect((await repo.listSessions()).map((s) => s.id)).toEqual(['a', 'b']);
    expect((await repo.listSessions(150)).map((s) => s.id)).toEqual(['b']);
    expect('dirty' in (await repo.listSessions())[0]).toBe(false);
  });

  it('rejects malformed sessions', async () => {
    await expect(repo.logSession({ ...log('', 1) })).rejects.toThrow(TypeError);
    await expect(repo.logSession({ ...log('x', Number.NaN) })).rejects.toThrow(TypeError);
    const s = await repo.logSession({ ...log('y', 1), durationSec: -3, accuracy: 7 });
    expect(s).toMatchObject({ durationSec: 0, accuracy: 1 });
  });
});

describe('settings', () => {
  it('returns defaults and merges partial updates', async () => {
    expect(await repo.getSettings()).toEqual(DEFAULT_SETTINGS);
    const s = await repo.saveSettings({ language: 'en', latencyMs: 25 });
    expect(s).toEqual({ ...DEFAULT_SETTINGS, language: 'en', latencyMs: 25 });
    await repo.saveSettings({ showFingers: false });
    expect(await repo.getSettings()).toEqual({ ...DEFAULT_SETTINGS, language: 'en', latencyMs: 25, showFingers: false });
  });

  it('ignores invalid values', async () => {
    const s = await repo.saveSettings({
      language: 'fr' as 'nl',
      masterVolume: Number.NaN,
      dailyGoalMin: '5' as unknown as number,
      midiInputId: 'dev-1',
    });
    expect(s.language).toBe('nl');
    expect(s.masterVolume).toBe(DEFAULT_SETTINGS.masterVolume);
    expect(s.dailyGoalMin).toBe(DEFAULT_SETTINGS.dailyGoalMin);
    expect(s.midiInputId).toBe('dev-1');
    expect((await repo.saveSettings({ midiInputId: null })).midiInputId).toBeNull();
  });

  it('marks only synced-key changes for upload', async () => {
    await repo.saveSettings({ latencyMs: 30 });
    let row = await getDb().kv.get(KV_SETTINGS);
    expect(row!.dirty).toBe(0);
    expect(row!.updatedAt).toBe(0);
    tick();
    await repo.saveSettings({ language: 'en' });
    row = await getDb().kv.get(KV_SETTINGS);
    expect(row!.dirty).toBe(1);
    expect(row!.updatedAt).toBe(t);
  });
});

describe('stats', () => {
  it('uses the injected clock and sessions', async () => {
    t = new Date(2026, 11, 6, 10).getTime();
    await repo.logSession({
      id: 'x',
      songId: 's',
      startedAt: new Date(2026, 11, 6, 9).getTime(),
      durationSec: 300,
      mode: 'play',
      hands: 'both',
      speed: 1,
      accuracy: 1,
      notesHit: 1,
      notesTotal: 1,
      updatedAt: 0,
    });
    await repo.saveSong(makeSong('s'));
    await repo.recordStepResult('s', 'all:both:play', { stars: 3, accuracy: 1, score: 1000, at: t });
    await repo.recordStepResult('gone', 'all:both:play', { stars: 3, accuracy: 1, score: 1000, at: t });
    const s = await repo.stats();
    expect(s).toMatchObject({ minutesToday: 5, streakDays: 1, totalMinutes: 5, songsMastered: 1 });
  });
});

describe('ensureBuiltinSongs', () => {
  const builtin = (id: string, title = id) => makeSong(id, { source: 'builtin', title, createdAt: 0, updatedAt: 0 });

  it('installs, keeps and upgrades built-ins without touching user flags', async () => {
    const r1 = await repo.ensureBuiltinSongs(() => [builtin('b1'), builtin('b2')]);
    expect(r1).toEqual({ added: 2, updated: 0, removed: 0 });
    const rec = await getDb().songs.get('b1');
    expect(rec).toMatchObject({ dirty: 0, flagsAt: 0, source: 'builtin' });

    tick();
    await repo.toggleFavorite('b1');
    tick();
    await repo.deleteSong('b2');

    expect(await repo.ensureBuiltinSongs(() => [builtin('b1'), builtin('b2')])).toEqual({ added: 0, updated: 0, removed: 0 });

    const r3 = await repo.ensureBuiltinSongs(async () => [builtin('b1', 'B1 v2'), builtin('b2', 'B2 v2')]);
    expect(r3).toEqual({ added: 0, updated: 2, removed: 0 });
    const b1 = (await repo.getSong('b1'))!;
    expect(b1.title).toBe('B1 v2');
    expect(b1.favorite).toBe(true);
    expect(await repo.getSong('b2')).toBeNull(); // stays deleted
  });

  it('removes built-ins that are no longer shipped but never wipes on an empty list', async () => {
    await repo.ensureBuiltinSongs(() => [builtin('b1'), builtin('b2')]);
    await repo.recordStepResult('b2', 'k', { stars: 1, accuracy: 1, score: 1, at: 1 });
    expect(await repo.ensureBuiltinSongs(() => [])).toEqual({ added: 0, updated: 0, removed: 0 });
    expect(await repo.ensureBuiltinSongs(() => [builtin('b1')])).toEqual({ added: 0, updated: 0, removed: 1 });
    expect(await repo.getSong('b2')).toBeNull();
    expect(await repo.getProgress('b2')).not.toBeNull();
  });

  it('never overwrites a user song with the same id and skips invalid entries', async () => {
    await repo.saveSong(makeSong('clash', { title: 'Mine' }));
    const r = await repo.ensureBuiltinSongs(() => [builtin('clash'), { id: '' } as never, builtin('ok'), builtin('ok')]);
    expect(r.added).toBe(1);
    expect((await repo.getSong('clash'))!.title).toBe('Mine');
  });

  it('applies flags received from the cloud before the song was installed', async () => {
    await getDb().kv.put({ key: KV_BUILTIN_FLAGS, value: { b1: { favorite: true, deleted: false, updatedAt: 77 } } });
    await repo.ensureBuiltinSongs(() => [builtin('b1')]);
    expect(await getDb().songs.get('b1')).toMatchObject({ favorite: true, flagsAt: 77 });
    expect((await getDb().kv.get(KV_BUILTIN_FLAGS))!.value).toEqual({});
  });

  it('hashes content, not timestamps', () => {
    const a = builtin('h');
    expect(repo.songContentHash(a)).toBe(repo.songContentHash({ ...a, updatedAt: 5, createdAt: 9, favorite: true }));
    expect(repo.songContentHash(a)).not.toBe(repo.songContentHash({ ...a, notes: a.notes.map((n, i) => (i === 3 ? { ...n, midi: n.midi + 1 } : n)) }));
    expect(repo.songContentHash(a)).not.toBe(repo.songContentHash({ ...a, tempos: [{ beat: 0, bpm: 101 }] }));
  });
});
