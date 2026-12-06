import type { PracticeSessionLog, Song, SongProgress } from '../../../core/types';
import { MASTERED, type SongInsight } from '../home/insights';
import type { StatsView } from '../home/stats';

export type AchievementId =
  | 'firstImport'
  | 'firstSession'
  | 'threeStars'
  | 'bothHands'
  | 'dailyGoal'
  | 'fiveDays'
  | 'fullTempo'
  | 'firstMastered'
  | 'fourWeeks'
  | 'flawless'
  | 'tenHours'
  | 'collector';

export interface Achievement {
  id: AchievementId;
  earned: boolean;
  /** Progress towards the goal for locked badges (cur may exceed target when earned). */
  cur: number;
  target: number;
}

export interface AchievementInput {
  songs: Song[];
  progress: Map<string, SongProgress>;
  insights: SongInsight[];
  sessions: readonly PracticeSessionLog[];
  stats: StatsView;
  goalMin: number;
}

/** Hands part of a step key `${sectionId|'all'}:${hands}:${mode}` (section ids may contain ':'). */
function stepHands(key: string): string {
  const parts = key.split(':');
  return parts.length >= 3 ? parts[parts.length - 2] : '';
}

/** All badges, computed locally from songs, progress, sessions and stats. */
export function computeAchievements({ songs, progress, insights, sessions, stats, goalMin }: AchievementInput): Achievement[] {
  const own = songs.filter((s) => s.source !== 'builtin').length;
  let threeStars = false;
  let bothHands = false;
  for (const p of progress.values()) {
    for (const [key, r] of Object.entries(p.best)) {
      if (r.stars === 3) threeStars = true;
      if (r.stars >= 1 && stepHands(key) === 'both') bothHands = true;
    }
  }
  let fullTempo = false;
  let flawless = false;
  for (const s of sessions) {
    if (s.mode === 'listen') continue;
    if (s.hands === 'both' && s.accuracy >= 0.6 && s.notesTotal > 0) bothHands = true;
    if (s.mode === 'play' && s.speed >= 0.999 && s.accuracy >= 0.8) fullTempo = true;
    if (s.accuracy >= 0.999 && s.notesTotal >= 20) flawless = true;
  }
  const bestMastery = insights.reduce((m, i) => Math.max(m, i.mastery), 0);
  const hours = stats.totalPracticeSec / 3600;
  const sessionCount = Math.max(stats.sessionsCount, sessions.length);
  const goal = Math.max(1, goalMin);

  const b = (id: AchievementId, cur: number, target: number, earned = cur >= target): Achievement => ({ id, earned, cur, target });
  return [
    b('firstImport', own, 1),
    b('firstSession', sessionCount, 1),
    b('threeStars', threeStars ? 1 : 0, 1),
    b('bothHands', bothHands ? 1 : 0, 1),
    // floor, like every minute shown: 9.6 minutes is not a 10-minute goal yet
    b('dailyGoal', Math.floor(stats.bestDayMinutes + 1e-6), goal),
    b('fiveDays', stats.longestDayStreak, 5),
    b('fullTempo', fullTempo ? 1 : 0, 1),
    b('firstMastered', Math.round(bestMastery * 100), Math.round(MASTERED * 100)),
    b('fourWeeks', stats.bestWeekStreak, 4),
    b('flawless', flawless ? 1 : 0, 1),
    b('tenHours', Math.floor(hours * 10) / 10, 10),
    b('collector', own, 5),
  ];
}
