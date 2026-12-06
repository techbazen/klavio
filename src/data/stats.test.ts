// Run in a fixed time zone with DST so local-vs-UTC mistakes show up.
process.env.TZ = 'Europe/Amsterdam';

import { describe, expect, it } from 'vitest';
import type { PracticeSessionLog, SongProgress } from '../core/types';
import { addDays, computeStats, dayKey, isSongMastered, msUntilNextLocalMidnight, parseDayKey, weekStartKey } from './stats';

/** Timestamp for a LOCAL wall-clock time. */
const local = (y: number, mo: number, d: number, h = 12, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

let n = 0;
function session(startedAt: number, durationSec: number, songId = 's1'): PracticeSessionLog {
  n++;
  return {
    id: `x${n}`,
    songId,
    startedAt,
    durationSec,
    mode: 'learn',
    hands: 'both',
    speed: 1,
    accuracy: 0.9,
    notesHit: 9,
    notesTotal: 10,
    updatedAt: startedAt,
  };
}

function progress(songId: string, best: SongProgress['best']): SongProgress {
  return { songId, best, lastPlayedAt: 1, totalPracticeSec: 1, playCount: 1, updatedAt: 1 };
}

describe('local date helpers', () => {
  it('uses the Amsterdam time zone in this test file', () => {
    expect(new Date(2026, 0, 15).getTimezoneOffset()).toBe(-60);
    expect(new Date(2026, 6, 15).getTimezoneOffset()).toBe(-120);
  });

  it('dayKey uses the local calendar, not UTC', () => {
    // 23:30 UTC on 10 March is 00:30 on 11 March in Amsterdam
    expect(dayKey(Date.UTC(2026, 2, 10, 23, 30))).toBe('2026-03-11');
    expect(dayKey(local(2026, 3, 10, 23, 59))).toBe('2026-03-10');
    expect(dayKey(local(2026, 3, 11, 0, 0))).toBe('2026-03-11');
  });

  it('parses and validates day keys', () => {
    expect(parseDayKey('2026-02-30')).toBeNull();
    expect(parseDayKey('2026-2-3')).toBeNull();
    expect(parseDayKey('2026-12-06')!.getDate()).toBe(6);
  });

  it('adds calendar days across DST changes and month/year ends', () => {
    expect(addDays('2026-03-28', 1)).toBe('2026-03-29');
    expect(addDays('2026-03-29', 1)).toBe('2026-03-30'); // 23-hour day
    expect(addDays('2026-10-25', 1)).toBe('2026-10-26'); // 25-hour day
    expect(addDays('2026-10-26', -1)).toBe('2026-10-25');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(() => addDays('nope', 1)).toThrow();
  });

  it('weeks start on Monday', () => {
    const key = weekStartKey(local(2026, 12, 6, 10)); // Sunday 6 Dec 2026
    expect(key).toBe('2026-11-30');
    expect(parseDayKey(key)!.getDay()).toBe(1);
    expect(weekStartKey(local(2026, 11, 30, 0, 5))).toBe('2026-11-30');
  });

  it('computes time to the next local midnight (also on DST days)', () => {
    expect(msUntilNextLocalMidnight(local(2026, 12, 6, 23, 0))).toBe(3600_000);
    // 29 March 2026 has only 23 hours in Amsterdam
    expect(msUntilNextLocalMidnight(local(2026, 3, 29, 0, 0))).toBe(23 * 3600_000);
  });
});

describe('computeStats', () => {
  const now = local(2026, 12, 6, 10); // Sunday morning

  it('is empty without sessions', () => {
    const s = computeStats({ sessions: [], progress: [], now });
    expect(s).toMatchObject({ streakDays: 0, longestStreakDays: 0, minutesToday: 0, minutesThisWeek: 0, totalMinutes: 0, songsMastered: 0, activeDays: 0 });
    expect(s.practiceDays).toEqual({});
  });

  it('attributes sessions to local days around midnight', () => {
    const s = computeStats({
      sessions: [session(local(2026, 12, 5, 23, 30), 600), session(local(2026, 12, 6, 0, 10), 300)],
      progress: [],
      now,
    });
    expect(s.practiceDays).toEqual({ '2026-12-05': 10, '2026-12-06': 5 });
    expect(s.minutesToday).toBe(5);
    expect(s.streakDays).toBe(2);
    expect(s.practicedToday).toBe(true);
  });

  it('counts the current and longest streak', () => {
    const sessions = [
      // 5-day run 20..24 Nov
      ...[20, 21, 22, 23, 24].map((d) => session(local(2026, 11, d, 18), 120)),
      // 3-day run 4..6 Dec (two sessions on the 5th)
      session(local(2026, 12, 4, 8), 60),
      session(local(2026, 12, 5, 8), 60),
      session(local(2026, 12, 5, 20), 90),
      session(local(2026, 12, 6, 7), 30),
    ];
    const s = computeStats({ sessions, progress: [], now });
    expect(s.streakDays).toBe(3);
    expect(s.longestStreakDays).toBe(5);
    expect(s.activeDays).toBe(8);
    expect(s.sessionsCount).toBe(9);
    expect(s.practiceDays['2026-12-05']).toBe(2.5);
    expect(s.bestDayMinutes).toBe(2.5);
  });

  it('keeps the streak alive until today ends, and breaks it after a missed day', () => {
    const sessions = [session(local(2026, 12, 4, 8), 60), session(local(2026, 12, 5, 8), 60)];
    expect(computeStats({ sessions, progress: [], now }).streakDays).toBe(2);
    expect(computeStats({ sessions, progress: [], now }).practicedToday).toBe(false);
    const later = local(2026, 12, 7, 9);
    expect(computeStats({ sessions, progress: [], now: later }).streakDays).toBe(0);
  });

  it('counts streaks across a DST change', () => {
    const sessions = [28, 29, 30].map((d) => session(local(2026, 3, d, 1, 30), 60));
    expect(computeStats({ sessions, progress: [], now: local(2026, 3, 30, 12) }).streakDays).toBe(3);
  });

  it('sums this week (Mon..today) and the total', () => {
    const sessions = [
      session(local(2026, 11, 29, 12), 600), // Sunday of the previous week
      session(local(2026, 11, 30, 0, 1), 120), // Monday
      session(local(2026, 12, 3, 12), 180),
      session(local(2026, 12, 6, 9), 60),
    ];
    const s = computeStats({ sessions, progress: [], now });
    expect(s.minutesThisWeek).toBe(6);
    expect(s.totalMinutes).toBe(16);
    expect(s.totalPracticeSec).toBe(960);
  });

  it('ignores invalid sessions', () => {
    const bad = [session(now, Number.NaN), session(now, -5), session(Number.NaN, 60), session(now, 0)];
    const s = computeStats({ sessions: bad, progress: [], now });
    expect(s.sessionsCount).toBe(0);
    expect(s.totalMinutes).toBe(0);
  });

  it('counts mastered songs that still exist', () => {
    const at = 1;
    const p = [
      progress('a', { 'all:both:play': { stars: 3, accuracy: 0.97, score: 900, at } }),
      progress('b', { 'all:both:play': { stars: 2, accuracy: 0.85, score: 700, at } }),
      progress('c', { 'all:both:perform': { stars: 3, accuracy: 0.99, score: 990, at } }),
      progress('d', { 'sec:1:both:play': { stars: 3, accuracy: 1, score: 1000, at } }),
      progress('gone', { 'all:both:play': { stars: 3, accuracy: 1, score: 1000, at } }),
    ];
    const s = computeStats({ sessions: [], progress: p, now, liveSongIds: new Set(['a', 'b', 'c', 'd']) });
    expect(s.songsMastered).toBe(2);
    const custom = computeStats({ sessions: [], progress: p, now, isMastered: (x) => x.songId === 'b' });
    expect(custom.songsMastered).toBe(1);
  });

  it('parses step keys whose section id contains colons', () => {
    expect(isSongMastered(progress('x', { 'a:b:both:play': { stars: 3, accuracy: 1, score: 1, at: 1 } }))).toBe(false);
    expect(isSongMastered(progress('x', { 'all:L:play': { stars: 3, accuracy: 1, score: 1, at: 1 } }))).toBe(false);
    expect(isSongMastered(progress('x', { 'all:both:learn': { stars: 3, accuracy: 1, score: 1, at: 1 } }))).toBe(false);
  });
});
