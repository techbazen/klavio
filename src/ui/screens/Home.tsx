import { CircleAlert, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAppStore } from '../appStore';
import { repo, useSongs, useStats } from '../data';
import { useStrings } from '../i18n';
import { HeroSkeleton, ContinueHero, WelcomeHero } from './home/HeroCard';
import { HomeHeader } from './home/HomeHeader';
import { Library } from './home/Library';
import { computeInsight, useAllProgress, useSessions, visibleSongs, type SongInsight } from './home/insights';
import { computeStatsView } from './home/stats';
import { WorkoutCard } from './home/WorkoutCard';
import { buildWorkout, storeWorkout } from './home/workout';
import './home/home.css';

const STR = {
  nl: {
    progressError: 'Je voortgang kon niet worden geladen. Je nummers zijn er gewoon nog.',
    retry: 'Opnieuw proberen',
    favError: 'Favoriet opslaan lukte niet. Probeer het nog eens.',
  },
  en: {
    progressError: 'Your progress couldn’t be loaded. Your songs are still here.',
    retry: 'Try again',
    favError: 'Couldn’t save favourite. Please try again.',
  },
};

export default function Home() {
  const t = useStrings(STR);
  const goalMin = useAppStore((s) => s.settings.dailyGoalMin);
  const reduceMotion = useAppStore((s) => s.settings.reduceMotion);
  const toast = useAppStore((s) => s.toast);

  const rawSongs = useSongs();
  const songs = useMemo(() => visibleSongs(rawSongs), [rawSongs]);
  const progress = useAllProgress();
  const sessions = useSessions();
  const rawStats = useStats();
  const stats = useMemo(() => computeStatsView(rawStats, sessions.data), [rawStats, sessions.data]);

  const insights = useMemo<SongInsight[] | undefined>(() => {
    if (!songs || !progress.data) return undefined;
    const map = progress.data;
    return songs.map((s) => computeInsight(s, map.get(s.id)));
  }, [songs, progress.data]);

  // optimistic favourites: the song list catches up once the repository has saved
  const [favOverride, setFavOverride] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!songs) return;
    setFavOverride((prev) => {
      const next: Record<string, boolean> = {};
      let changed = false;
      for (const [id, v] of Object.entries(prev)) {
        const s = songs.find((x) => x.id === id);
        if (s && !!s.favorite !== v) next[id] = v;
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [songs]);

  const savedFav = useMemo(() => new Map((songs ?? []).map((s) => [s.id, !!s.favorite])), [songs]);
  const isFavorite = useCallback((id: string) => favOverride[id] ?? savedFav.get(id) ?? false, [favOverride, savedFav]);

  const toggleFavorite = useCallback(
    (id: string) => {
      if (!savedFav.has(id)) return;
      const next = !isFavorite(id);
      setFavOverride((p) => ({ ...p, [id]: next }));
      // setFavorite (not toggle) keeps quick double taps idempotent
      repo.setFavorite(id, next).catch((e: unknown) => {
        console.error('setFavorite failed', e);
        setFavOverride((p) => {
          const copy = { ...p };
          delete copy[id];
          return copy;
        });
        toast(t('favError'), 'err');
      });
    },
    [savedFav, isFavorite, toast, t],
  );

  const recent = useMemo(
    () => insights?.filter((i) => i.lastPlayedAt > 0).sort((a, b) => b.lastPlayedAt - a.lastPlayedAt)[0],
    [insights],
  );

  const starter = useMemo(() => {
    if (!insights?.length) return undefined;
    const pool = insights.some((i) => i.song.source === 'builtin') ? insights.filter((i) => i.song.source === 'builtin') : insights;
    // easiest first; among equals keep the curated library order (newest createdAt first:
    // "Altijd is Kortjakje ziek" leads the built-ins), then the shortest
    return [...pool].sort(
      (a, b) => a.song.difficulty - b.song.difficulty || b.song.createdAt - a.song.createdAt || a.durationSec - b.durationSec,
    )[0];
  }, [insights]);

  const workout = useMemo(() => (insights && sessions.data ? buildWorkout(insights, sessions.data) : undefined), [insights, sessions.data]);
  useEffect(() => {
    if (workout && !workout.fromStorage && workout.items.length) storeWorkout(workout.day, workout.items);
  }, [workout]);

  const loading = !insights;
  const showWorkout = !!recent && !!workout && workout.items.length > 0;

  return (
    <div className={`page hm-page ${reduceMotion ? 'kl-rm' : ''}`}>
      <HomeHeader stats={stats} goalMin={goalMin} loading={rawStats === undefined && !sessions.data} />

      {progress.error && (
        <div className="hm-alert" role="alert">
          <CircleAlert size={20} aria-hidden="true" />
          <span>{t('progressError')}</span>
          <button type="button" className="btn sm" onClick={progress.reload}>
            <RefreshCw size={16} aria-hidden="true" />
            {t('retry')}
          </button>
        </div>
      )}

      <div className={`hm-top ${showWorkout ? 'with-side' : ''}`}>
        <div className="hm-hero-wrap">
          {loading ? <HeroSkeleton /> : recent ? <ContinueHero insight={recent} /> : <WelcomeHero starter={starter} />}
        </div>
        {showWorkout && workout && <WorkoutCard items={workout.items} />}
      </div>

      <Library insights={insights} isFavorite={isFavorite} onToggleFavorite={toggleFavorite} />
    </div>
  );
}
