import { describe, expect, it } from 'vitest';
import type { SongProgress } from '../core/types';
import { quantizeNote } from './codec';
import {
  builtinFlagsToWire,
  docIdFor,
  joinChunks,
  peekSongDoc,
  progressToWire,
  sessionToWire,
  settingsToWire,
  songToWire,
  wireToProgress,
  wireToSession,
  wireToSettings,
  wireToSong,
} from './wire';
import { makeSong, randomNotes } from './testUtils';

describe('song wire format', () => {
  it('round-trips a song with inline notes', () => {
    const song = makeSong('a', { favorite: true, notesText: 'arr. me', originalFileName: 'a.mid', updatedAt: 55 });
    const { doc, chunks } = songToWire(song, 'r1');
    expect(chunks).toEqual([]);
    expect(doc.chunks).toBe(0);
    expect(doc.notes).toBeInstanceOf(Uint8Array);
    expect(doc).toMatchObject({ id: 'a', updatedAt: 55, favorite: true, deleted: false, title: 'Song a', noteCount: song.notes.length });
    const back = wireToSong(doc);
    expect(back?.kind).toBe('song');
    if (back?.kind !== 'song') return;
    expect(back.song).toEqual({ ...song, deleted: false, notes: song.notes.map((n) => quantizeNote(n)) });
  });

  it('carries unknown future Song fields through the meta JSON', () => {
    const song = { ...makeSong('a'), extra: { nested: [[1, 2]], '__odd__': true } } as never;
    const back = wireToSong(songToWire(song, 'r').doc);
    expect(back?.kind === 'song' && (back.song as unknown as { extra: unknown }).extra).toEqual({ nested: [[1, 2]], '__odd__': true });
  });

  it('splits large songs into chunks and reassembles them', () => {
    const song = makeSong('big', { notes: randomNotes(5000, 9) });
    const { doc, chunks } = songToWire(song, 'rev-7', { maxDocBytes: 6000, chunkBytes: 1000 });
    expect(doc.notes).toBeNull();
    expect(doc.chunks).toBe(chunks.length);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.rev === 'rev-7' && c.data.length <= 1000)).toBe(true);
    // order of chunk docs does not matter
    const bytes = joinChunks([...chunks].reverse(), doc.chunks!, 'rev-7');
    const back = wireToSong(doc, bytes);
    expect(back?.kind === 'song' && back.song.notes).toEqual(song.notes.map((n) => quantizeNote(n)));
  });

  it('refuses chunks from another version or with gaps', () => {
    const { doc, chunks } = songToWire(makeSong('big', { notes: randomNotes(3000) }), 'v2', { maxDocBytes: 5000, chunkBytes: 800 });
    expect(joinChunks(chunks.slice(1), doc.chunks!, 'v2')).toBeNull();
    expect(joinChunks(chunks.map((c, i) => (i === 0 ? { ...c, rev: 'v1' } : c)), doc.chunks!, 'v2')).toBeNull();
    expect(() => wireToSong(doc, null)).toThrow(/note data missing/);
  });

  it('turns deleted songs into small tombstones', () => {
    const { doc } = songToWire(makeSong('a', { deleted: true, updatedAt: 9 }), 'r');
    expect(doc).toEqual({ id: 'a', v: 1, updatedAt: 9, source: 'midi', deleted: true, favorite: false });
    expect(wireToSong(doc)).toEqual({ kind: 'tombstone', id: 'a', updatedAt: 9 });
  });

  it('encodes built-in flags', () => {
    const doc = builtinFlagsToWire('b', { favorite: true, deleted: false, updatedAt: 12 });
    expect(wireToSong(doc)).toEqual({ kind: 'builtin', id: 'b', flags: { favorite: true, deleted: false, updatedAt: 12 } });
    expect(peekSongDoc(doc)).toMatchObject({ builtin: true, updatedAt: 12 });
  });

  it('rejects malformed documents', () => {
    expect(wireToSong(null)).toBeNull();
    expect(wireToSong({ id: 'x' })).toBeNull();
    expect(wireToSong({ updatedAt: 1 })).toBeNull();
    expect(() => wireToSong({ id: 'x', updatedAt: 1, notes: new Uint8Array([1, 2]) })).toThrow();
  });

  it('fills defaults for minimal song docs', () => {
    const { doc } = songToWire(makeSong('m'), 'r');
    const back = wireToSong({ ...doc, meta: undefined });
    expect(back?.kind === 'song' && back.song).toMatchObject({ title: 'Song m', tempos: [{ beat: 0, bpm: 120 }], sections: [], tags: [] });
  });
});

describe('progress, sessions, settings', () => {
  it('round-trips progress with arbitrary step keys', () => {
    const p: SongProgress = {
      songId: 's',
      best: { 'all:both:play': { stars: 3, accuracy: 1, score: 1000, at: 5 }, '': { stars: 1, accuracy: 0, score: 0, at: 0 }, '__x__.y': { stars: 2, accuracy: 0.5, score: 3, at: 4 } },
      lastPlayedAt: 9,
      totalPracticeSec: 30,
      playCount: 2,
      updatedAt: 10,
    };
    const back = wireToProgress(progressToWire(p))!;
    // empty keys cannot be represented and are dropped
    const { '': _empty, ...rest } = p.best;
    expect(back).toEqual({ ...p, best: rest });
    expect(wireToProgress({ songId: 's' })).toBeNull();
  });

  it('round-trips sessions and validates enums', () => {
    const s = { id: 'x', songId: 's', startedAt: 1, durationSec: 60, mode: 'play' as const, hands: 'L' as const, speed: 0.5, accuracy: 0.9, notesHit: 9, notesTotal: 10, updatedAt: 3 };
    expect(wireToSession(sessionToWire(s))).toEqual(s);
    expect(wireToSession({ ...sessionToWire(s), mode: 'weird', hands: 3 })).toMatchObject({ mode: 'learn', hands: 'both' });
    expect(wireToSession({ id: 'x' })).toBeNull();
  });

  it('only syncs shared settings', () => {
    const w = settingsToWire({ values: { language: 'en', latencyMs: 30 } as never, updatedAt: 4 });
    expect(w).toEqual({ settings: { language: 'en' }, settingsUpdatedAt: 4 });
    expect(wireToSettings(w)).toEqual({ values: { language: 'en' }, updatedAt: 4 });
    expect(wireToSettings({})).toBeNull();
  });
});

describe('docIdFor', () => {
  it('passes valid ids and escapes invalid ones', () => {
    expect(docIdFor('song-1')).toBe('song-1');
    expect(docIdFor('a/b')).toBe('x~a%2Fb');
    expect(docIdFor('.')).toBe('x~%2E');
    expect(docIdFor('..')).toBe('x~%2E%2E');
    expect(docIdFor('__x__')).toBe('x~__x__');
    expect(docIdFor('x~1')).toBe('x~x~1');
    expect(docIdFor('a/b')).not.toBe(docIdFor('a%2Fb'));
  });
});
