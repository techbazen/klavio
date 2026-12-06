import type { PracticeSessionLog } from '../../../core/types';
import { addDays, dayDiff, dayKey, parseDayKey, startOfDay, startOfWeek } from './dates';

/**
 * Everything the Home header and the Progress screen show about practice time,
 * normalised from the data layer's `useStats()` result.
 *
 * The data module owns the canonical numbers (weekly streak incl. "bevriezers"/freezes,
 * totals, session count). Every value it does not provide is derived here from the
 * per-day minutes (`practiceDays`), so the screens stay correct even with a minimal Stats.
 */
export interface StatsView {
  /** Local 'YYYY-MM-DD' -> minutes practised that day. */
  practiceDays: Record<string, number>;
  minutesToday: number;
  minutesThisWeek: number;
  totalPracticeSec: number;
  /** Consecutive weeks (Mon..Sun) with practice; the current week counts once practised. */
  weekStreak: number;
  bestWeekStreak: number;
  /** Banked streak freezes ("bevriezers"). */
  freezes: number;
  sessionsCount: number;
  /** Number of distinct days with practice. */
  activeDays: number;
  currentDayStreak: number;
  longestDayStreak: number;
  /** Most minutes in a single day. */
  bestDayMinutes: number;
  /** Whether the current week already has practice (keeps the flame lit). */
  practicedThisWeek: boolean;
}

type Loose = Record<string, unknown>;

function isObj(v: unknown): v is Loose {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function pickNum(o: Loose, keys: string[]): number | undefined {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return undefined;
}

function pickDays(o: Loose): Record<string, number> | undefined {
  for (const k of ['practiceDays', 'days', 'minutesByDay']) {
    const v = o[k];
    if (isObj(v)) {
      const out: Record<string, number> = {};
      for (const [day, min] of Object.entries(v)) {
        if (typeof min === 'number' && Number.isFinite(min) && min > 0 && parseDayKey(day)) out[day] = min;
      }
      return out;
    }
  }
  return undefined;
}

function daysFromSessions(sessions: readonly PracticeSessionLog[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of sessions) {
    if (!(s.durationSec > 0)) continue;
    const k = dayKey(new Date(s.startedAt));
    out[k] = (out[k] ?? 0) + s.durationSec / 60;
  }
  return out;
}

/** Longest run and the run ending at `end` (or the day before) over sorted day dates. */
function runs(dates: Date[], stepDays: number, end: Date): { longest: number; current: number } {
  if (!dates.length) return { longest: 0, current: 0 };
  let longest = 1;
  let run = 1;
  for (let i = 1; i < dates.length; i++) {
    run = dayDiff(dates[i - 1], dates[i]) === stepDays ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  // current: count backwards from the latest date if it is "end" or one step before it
  const last = dates[dates.length - 1];
  const gap = dayDiff(last, end);
  if (gap > stepDays) return { longest, current: 0 };
  let current = 1;
  for (let i = dates.length - 1; i > 0; i--) {
    if (dayDiff(dates[i - 1], dates[i]) === stepDays) current++;
    else break;
  }
  return { longest, current };
}

/** A freeze is earned for every 4 consecutive practice weeks (max 2 banked). */
export const FREEZE_EVERY_WEEKS = 4;
export const MAX_FREEZES = 2;

/**
 * Weekly streak with "bevriezers" (streak freezes), like Simply Piano: every week (Mon..Sun)
 * with practice extends the streak; a missed week is covered automatically by a banked freeze,
 * otherwise the streak resets. The current week never breaks the streak (there is still time).
 */
export function weeklyStreak(weekStarts: Date[], currentWeek: Date): { current: number; best: number; freezes: number } {
  if (!weekStarts.length) return { current: 0, best: 0, freezes: 0 };
  const practiced = new Set(weekStarts.map((d) => dayKey(d)));
  let streak = 0;
  let best = 0;
  let freezes = 0;
  for (let w = weekStarts[0]; w.getTime() <= currentWeek.getTime(); w = addDays(w, 7)) {
    const isCurrent = w.getTime() === currentWeek.getTime();
    if (practiced.has(dayKey(w))) {
      streak++;
      if (streak % FREEZE_EVERY_WEEKS === 0 && freezes < MAX_FREEZES) freezes++;
    } else if (!isCurrent) {
      if (freezes > 0 && streak > 0) freezes--;
      else streak = 0;
    }
    best = Math.max(best, streak);
  }
  return { current: streak, best, freezes: streak > 0 ? freezes : 0 };
}

export function computeStatsView(raw: unknown, sessions: readonly PracticeSessionLog[] | undefined, now: Date = new Date()): StatsView {
  const o: Loose = isObj(raw) ? raw : {};
  const practiceDays = pickDays(o) ?? (sessions ? daysFromSessions(sessions) : {});

  const today = startOfDay(now);
  const todayKey = dayKey(today);
  const weekStart = startOfWeek(today);

  const dayDates = Object.keys(practiceDays)
    .filter((k) => practiceDays[k] > 0)
    .map((k) => parseDayKey(k))
    .filter((d): d is Date => d !== null && d.getTime() <= today.getTime())
    .sort((a, b) => a.getTime() - b.getTime());

  let derivedWeek = 0;
  let derivedTotalMin = 0;
  let bestDayMinutes = 0;
  for (const [k, m] of Object.entries(practiceDays)) {
    derivedTotalMin += m;
    bestDayMinutes = Math.max(bestDayMinutes, m);
    const d = parseDayKey(k);
    if (d && d.getTime() >= weekStart.getTime() && d.getTime() <= today.getTime()) derivedWeek += m;
  }

  const dayRuns = runs(dayDates, 1, today);
  const weekStarts: Date[] = [];
  for (const d of dayDates) {
    const w = startOfWeek(d);
    if (!weekStarts.length || weekStarts[weekStarts.length - 1].getTime() !== w.getTime()) weekStarts.push(w);
  }
  const weekly = weeklyStreak(weekStarts, weekStart);
  const practicedThisWeek = weekStarts.length > 0 && weekStarts[weekStarts.length - 1].getTime() === weekStart.getTime();

  // The data layer may own the weekly streak + freezes; otherwise they are derived from practiceDays.
  const weekStreak = Math.max(0, Math.round(pickNum(o, ['weekStreak', 'streakWeeks', 'weeklyStreak', 'currentWeekStreak']) ?? weekly.current));
  const bestWeekStreak = Math.max(weekStreak, Math.round(pickNum(o, ['bestWeekStreak', 'longestWeekStreak', 'maxWeekStreak']) ?? weekly.best));
  const freezes = pickNum(o, ['freezes', 'streakFreezes', 'freezesLeft', 'freezesAvailable']) ?? weekly.freezes;
  const totalSec =
    pickNum(o, ['totalPracticeSec', 'totalSec', 'totalSeconds']) ??
    (() => {
      const min = pickNum(o, ['totalPracticeMin', 'totalMinutes']);
      return min !== undefined ? min * 60 : undefined;
    })() ??
    derivedTotalMin * 60;
  const sessionsRaw = o.sessions;
  const sessionsCount =
    pickNum(o, ['sessionCount', 'sessionsCount', 'totalSessions']) ??
    (typeof sessionsRaw === 'number' ? sessionsRaw : Array.isArray(sessionsRaw) ? sessionsRaw.length : undefined) ??
    sessions?.length ??
    0;

  return {
    practiceDays,
    minutesToday: pickNum(o, ['minutesToday', 'todayMinutes']) ?? practiceDays[todayKey] ?? 0,
    minutesThisWeek: pickNum(o, ['minutesThisWeek', 'weekMinutes']) ?? derivedWeek,
    totalPracticeSec: Math.max(0, totalSec),
    weekStreak,
    bestWeekStreak,
    freezes: Math.max(0, Math.round(freezes)),
    sessionsCount,
    activeDays: dayDates.length,
    currentDayStreak: dayRuns.current,
    longestDayStreak: dayRuns.longest,
    bestDayMinutes,
    practicedThisWeek: practicedThisWeek || (pickNum(o, ['minutesThisWeek', 'weekMinutes']) ?? 0) > 0,
  };
}

/**
 * Whole minutes for display, rounded DOWN so a shown "10/10 min" really means the goal is met;
 * a short first practice shows "<1" instead of a discouraging "0".
 */
export function minutesLabel(min: number): string {
  if (!(min > 0)) return '0';
  if (min < 1) return '<1';
  return String(Math.floor(min + 1e-6));
}

/** "<1 min", "45 min", "2 u 05 min" / "2 h 05 min". */
export function formatPracticeTime(totalSec: number, lang: 'nl' | 'en'): string {
  const totalMin = Math.floor(Math.max(0, totalSec) / 60 + 1e-6);
  if (totalMin < 60) return `${minutesLabel(totalSec / 60)} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  const hu = lang === 'en' ? 'h' : 'u';
  return m ? `${h} ${hu} ${String(m).padStart(2, '0')} min` : `${h} ${hu}`;
}

/** Last `n` local days ending today, oldest first. */
export function lastDays(n: number, now: Date = new Date()): Date[] {
  const today = startOfDay(now);
  return Array.from({ length: n }, (_, i) => addDays(today, i - (n - 1)));
}
