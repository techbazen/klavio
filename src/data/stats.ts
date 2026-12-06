/**
 * Practice statistics (pure functions). All day boundaries use the device's LOCAL calendar,
 * never UTC: a session at 23:30 counts for that evening, one at 00:10 for the next day.
 */
import type { PracticeSessionLog, SongProgress } from '../core/types';

export interface Stats {
  /** Consecutive local days with practice ending today (or yesterday, if today has none yet). */
  streakDays: number;
  longestStreakDays: number;
  practicedToday: boolean;
  minutesToday: number;
  /** Monday .. today (local week). */
  minutesThisWeek: number;
  totalMinutes: number;
  totalPracticeSec: number;
  songsMastered: number;
  sessionsCount: number;
  /** Number of distinct local days with practice. */
  activeDays: number;
  bestDayMinutes: number;
  /** Local 'YYYY-MM-DD' -> minutes practised (2 decimals). Only days with practice. */
  practiceDays: Record<string, number>;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** Local calendar day of a timestamp as 'YYYY-MM-DD'. */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local midnight of a 'YYYY-MM-DD' key, or null if malformed. */
export function parseDayKey(key: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) || dayKey(d.getTime()) !== key ? null : d;
}

/** Shift a day key by whole calendar days (DST-safe: uses calendar arithmetic, not 24h steps). */
export function addDays(key: string, days: number): string {
  const d = parseDayKey(key);
  if (!d) throw new RangeError(`Invalid day key ${key}`);
  return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime());
}

/** Day key of the Monday of the local week containing `ms`. */
export function weekStartKey(ms: number): string {
  const d = new Date(ms);
  const offset = (d.getDay() + 6) % 7; // Monday = 0
  return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - offset).getTime());
}

/** Milliseconds until the next local midnight (for refreshing "today" values). */
export function msUntilNextLocalMidnight(ms: number): number {
  const d = new Date(ms);
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  return Math.max(1, next - ms);
}

const round2 = (x: number) => Math.round(x * 100) / 100;

/**
 * Default mastery rule: 3 stars on a whole-song, both-hands step in play/perform mode.
 * Step keys look like `${sectionId|'all'}:${hands}:${mode}` (section ids may contain ':').
 */
export function isSongMastered(p: SongProgress): boolean {
  for (const [key, r] of Object.entries(p.best ?? {})) {
    if (!r || r.stars < 3) continue;
    const parts = key.split(':');
    if (parts.length < 3) continue;
    const mode = parts[parts.length - 1];
    const hands = parts[parts.length - 2];
    const section = parts.slice(0, -2).join(':');
    if (section === 'all' && hands === 'both' && (mode === 'play' || mode === 'perform')) return true;
  }
  return false;
}

export interface StatsInput {
  sessions: readonly PracticeSessionLog[];
  progress: readonly SongProgress[];
  /** Ids of songs that still exist (not deleted); mastered songs outside this set are ignored. */
  liveSongIds?: ReadonlySet<string>;
  now: number;
  isMastered?: (p: SongProgress) => boolean;
}

export function computeStats(input: StatsInput): Stats {
  const { sessions, progress, liveSongIds, now } = input;
  const mastered = input.isMastered ?? isSongMastered;

  const secByDay = new Map<string, number>();
  let totalSec = 0;
  let sessionsCount = 0;
  for (const s of sessions) {
    const sec = s.durationSec;
    if (!(typeof sec === 'number' && Number.isFinite(sec) && sec > 0)) continue;
    if (!Number.isFinite(s.startedAt)) continue;
    sessionsCount++;
    totalSec += sec;
    const k = dayKey(s.startedAt);
    secByDay.set(k, (secByDay.get(k) ?? 0) + sec);
  }

  const practiceDays: Record<string, number> = {};
  let bestDayMinutes = 0;
  for (const k of [...secByDay.keys()].sort()) {
    const min = round2(secByDay.get(k)! / 60);
    practiceDays[k] = min;
    if (min > bestDayMinutes) bestDayMinutes = min;
  }

  const today = dayKey(now);
  const practicedToday = (secByDay.get(today) ?? 0) > 0;

  // current streak: today counts if practised; otherwise the streak is still alive from yesterday
  let streakDays = 0;
  let cursor = practicedToday ? today : addDays(today, -1);
  while (secByDay.has(cursor)) {
    streakDays++;
    cursor = addDays(cursor, -1);
  }

  // longest streak over all days
  let longestStreakDays = 0;
  let run = 0;
  let prevKey: string | null = null;
  for (const k of Object.keys(practiceDays)) {
    run = prevKey !== null && addDays(prevKey, 1) === k ? run + 1 : 1;
    if (run > longestStreakDays) longestStreakDays = run;
    prevKey = k;
  }

  const weekStart = weekStartKey(now);
  let weekSec = 0;
  for (const [k, sec] of secByDay) if (k >= weekStart && k <= today) weekSec += sec;

  let songsMastered = 0;
  for (const p of progress) {
    if (liveSongIds && !liveSongIds.has(p.songId)) continue;
    if (mastered(p)) songsMastered++;
  }

  return {
    streakDays,
    longestStreakDays,
    practicedToday,
    minutesToday: round2((secByDay.get(today) ?? 0) / 60),
    minutesThisWeek: round2(weekSec / 60),
    totalMinutes: round2(totalSec / 60),
    totalPracticeSec: Math.round(totalSec),
    songsMastered,
    sessionsCount,
    activeDays: secByDay.size,
    bestDayMinutes,
    practiceDays,
  };
}
