/**
 * Regression tests from the adversarial review of the data module (each test reproduces a bug
 * that existed before the fix).
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppSettings, NoteEvent } from '../core/types';
import { CodecError, decodeNotes, encodeNotes, quantizeNote } from './codec';
import { setClock } from './clock';
import { getDb } from './db';
import * as repo from './repo';
import { makeSong } from './testUtils';

let t = 1_000_000;
beforeEach(async () => {
  t = 1_000_000;
  setClock(() => t);
  await repo.resetLocalData();
});
afterEach(() => setClock(null));

describe('repo review fixes', () => {
  it('toggleFavorite is atomic: two quick taps toggle twice', async () => {
    await repo.saveSong(makeSong('t'));
    const results = await Promise.all([repo.toggleFavorite('t'), repo.toggleFavorite('t')]);
    expect(results.sort()).toEqual([false, true]);
    expect((await repo.getSong('t'))!.favorite).toBe(false);
  });

  it('settings sanitising never touches the object prototype', async () => {
    const hostile = JSON.parse('{"__proto__": {"language": "en", "polluted": true}, "showFingers": false}') as Partial<AppSettings>;
    const s = await repo.saveSettings(hostile);
    expect(s.showFingers).toBe(false);
    expect(s.language).toBe('nl');
    const stored = (await getDb().kv.get('settings'))!.value as Record<string, unknown>;
    expect(Object.getPrototypeOf(stored)).toBe(Object.prototype);
    expect((stored as { polluted?: boolean }).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(repo.sanitizeSettings(hostile))).toBe(Object.prototype);
  });
});

describe('stats', () => {
  it('counts only mastered songs that still exist (deleted and unknown songs are ignored)', async () => {
    const win = { stars: 3 as const, accuracy: 1, score: 1000, at: t };
    await repo.saveSong(makeSong('keep'));
    await repo.saveSong(makeSong('del'));
    await repo.saveSong(makeSong('half'));
    await repo.recordStepResult('keep', 'all:both:play', win);
    await repo.recordStepResult('del', 'all:both:play', win);
    await repo.recordStepResult('ghost', 'all:both:play', win);
    await repo.recordStepResult('half', 'all:both:learn', win);
    await repo.deleteSong('del');
    expect((await repo.stats()).songsMastered).toBe(1);
    expect((await repo.stats({ isMastered: (p) => Object.keys(p.best).length > 0 })).songsMastered).toBe(2);
  });
});

describe('codec review fixes', () => {
  it('never produces bytes it cannot decode: huge time spans are rejected at encode time', () => {
    const notes: NoteEvent[] = [
      { id: 0, midi: 60, start: -4e12, dur: 1, vel: 1, hand: 'R' },
      { id: 1, midi: 60, start: 4e12, dur: 1, vel: 1, hand: 'R' },
    ];
    let bytes: Uint8Array | null = null;
    try {
      bytes = encodeNotes(notes);
    } catch (e) {
      expect(e).toBeInstanceOf(CodecError);
    }
    if (bytes) expect(decodeNotes(bytes)).toEqual(notes.map((n) => quantizeNote(n)));
  });

  it('rejects a header that claims far more data than the payload can inflate to (no huge allocation)', () => {
    const good = encodeNotes([{ id: 0, midi: 60, start: 0, dur: 1, vel: 1, hand: 'R' }]);
    // 'K' 'N' v1, varint rawLength = 150_000_000, then the (tiny) deflate payload of `good`
    const headerLen = 3 + 1; // good's rawLength fits in one varint byte
    const big = [0x80 | (150_000_000 & 0x7f), 0x80 | ((150_000_000 >>> 7) & 0x7f), 0x80 | ((150_000_000 >>> 14) & 0x7f), (150_000_000 >>> 21) & 0x7f];
    const forged = new Uint8Array([0x4b, 0x4e, 1, ...big, ...good.subarray(headerLen)]);
    expect(() => decodeNotes(forged)).toThrow(/too large/);
  });

  it('still round-trips large but representable spans', () => {
    const notes: NoteEvent[] = [
      { id: 0, midi: 60, start: -2e12, dur: 1, vel: 1, hand: 'R' },
      { id: 1, midi: 60, start: 2e12, dur: 2e12, vel: 1, hand: 'L' },
    ];
    expect(decodeNotes(encodeNotes(notes))).toEqual(notes);
  });
});
