import { useMemo, useState } from 'react';
import { useAppStore } from '../appStore';
import { useSongs, useStats } from '../data';
import { useStrings } from '../i18n';
import { MASTERED, computeInsight, useAllProgress, useSessions, visibleSongs } from './home/insights';
import { computeStatsView } from './home/stats';
import { Achievements } from './progress/Achievements';
import { computeAchievements } from './progress/achievementRules';
import { DailyMinutesChart } from './progress/DailyMinutesChart';
import { KpiRow } from './progress/KpiRow';
import { PracticeHeatmap } from './progress/PracticeHeatmap';
import { RecentSessions } from './progress/RecentSessions';
import './progress/progress.css';

const STR = {
  nl: {
    title: 'Voortgang',
    sub: 'Elke minuut telt. Kijk hoe je groeit.',
    subStreak: 'Al {n} weken op rij aan het oefenen. Ga zo door!',
  },
  en: {
    title: 'Progress',
    sub: 'Every minute counts. See how you’re growing.',
    subStreak: 'Practising {n} weeks in a row. Keep it up!',
  },
};

export default function Progress() {
  const t = useStrings(STR);
  const goalMin = useAppStore((s) => s.settings.dailyGoalMin);
  const reduceMotion = useAppStore((s) => s.settings.reduceMotion);
  const [now] = useState(() => new Date());

  const rawSongs = useSongs();
  const songs = useMemo(() => visibleSongs(rawSongs), [rawSongs]);
  const progress = useAllProgress();
  const sessions = useSessions();
  const rawStats = useStats();
  const stats = useMemo(() => computeStatsView(rawStats, sessions.data, now), [rawStats, sessions.data, now]);
  const statsLoading = rawStats === undefined && sessions.data === undefined;

  const insights = useMemo(() => {
    if (!songs || !progress.data) return undefined;
    const map = progress.data;
    return songs.map((s) => computeInsight(s, map.get(s.id)));
  }, [songs, progress.data]);

  const mastered = insights?.filter((i) => i.mastery >= MASTERED).length ?? 0;

  const achievements = useMemo(() => {
    if (!songs || !progress.data || !insights || !sessions.data || statsLoading) return undefined;
    return computeAchievements({ songs, progress: progress.data, insights, sessions: sessions.data, stats, goalMin });
  }, [songs, progress.data, insights, sessions.data, stats, goalMin, statsLoading]);

  return (
    <div className={`page pg-page ${reduceMotion ? 'kl-rm' : ''}`}>
      <header className="page-head pg-head">
        <div>
          <h1>{t('title')}</h1>
          <p className="muted" style={{ marginTop: 6 }}>
            {!statsLoading && stats.weekStreak >= 2 ? t('subStreak', { n: stats.weekStreak }) : t('sub')}
          </p>
        </div>
      </header>

      <KpiRow stats={stats} goalMin={goalMin} mastered={mastered} songCount={songs?.length ?? 0} loading={statsLoading || !insights} />

      <div className="pg-charts">
        {statsLoading ? (
          <>
            <div className="card pad pg-card pg-chart-skel" aria-hidden="true">
              <div className="skeleton" style={{ height: 20, width: 180 }} />
              <div className="skeleton" style={{ height: 190, marginTop: 18 }} />
            </div>
            <div className="card pad pg-card pg-chart-skel" aria-hidden="true">
              <div className="skeleton" style={{ height: 20, width: 160 }} />
              <div className="skeleton" style={{ height: 190, marginTop: 18 }} />
            </div>
          </>
        ) : (
          <>
            <PracticeHeatmap days={stats.practiceDays} goalMin={goalMin} now={now} />
            <DailyMinutesChart days={stats.practiceDays} goalMin={goalMin} now={now} />
          </>
        )}
      </div>

      <RecentSessions sessions={sessions.data} songs={songs} error={sessions.error} onRetry={sessions.reload} now={now} />

      <Achievements items={achievements} goalMin={goalMin} />
    </div>
  );
}
