import { Check, Flame, Plus, Snowflake } from 'lucide-react';
import { ProgressRing } from '../../components/common';
import { useStrings } from '../../i18n';
import { navigate } from '../../router';
import { dayPart } from './dates';
import { minutesLabel, type StatsView } from './stats';

const STR = {
  nl: {
    morning: 'Goedemorgen!',
    afternoon: 'Goedemiddag!',
    evening: 'Goedenavond!',
    subGoalMet: 'Dagdoel gehaald. Wat een ritme!',
    subAlmost: 'Nog {n} min tot je dagdoel.',
    subKeepStreak: 'Speel deze week om je reeks van {n} weken vast te houden.',
    subKeepStreak1: 'Speel deze week om je reeks vast te houden.',
    subStart: 'Klaar om te spelen? Een paar minuten per dag maakt het verschil.',
    week: 'week op rij',
    weeks: 'weken op rij',
    noStreak: 'Start je reeks',
    streakAria: 'Reeks: {n} weken op rij. Bekijk je voortgang.',
    freezesAria: '{n} bevriezers: die beschermen je reeks als je een week overslaat.',
    freezeAria1: '1 bevriezer: die beschermt je reeks als je een week overslaat.',
    today: 'vandaag',
    goalAria: 'Dagdoel: {m} van {g} minuten geoefend. Bekijk je voortgang.',
    add: 'Nummer toevoegen',
  },
  en: {
    morning: 'Good morning!',
    afternoon: 'Good afternoon!',
    evening: 'Good evening!',
    subGoalMet: 'Daily goal reached. Great rhythm!',
    subAlmost: '{n} min to go for your daily goal.',
    subKeepStreak: 'Play this week to keep your {n}-week streak.',
    subKeepStreak1: 'Play this week to keep your streak.',
    subStart: 'Ready to play? A few minutes a day makes all the difference.',
    week: 'week streak',
    weeks: 'week streak',
    noStreak: 'Start your streak',
    streakAria: 'Streak: {n} weeks in a row. View your progress.',
    freezesAria: '{n} streak freezes: they protect your streak if you skip a week.',
    freezeAria1: '1 streak freeze: it protects your streak if you skip a week.',
    today: 'today',
    goalAria: 'Daily goal: {m} of {g} minutes practised. View your progress.',
    add: 'Add song',
  },
};

export function HomeHeader({ stats, goalMin, loading }: { stats: StatsView; goalMin: number; loading: boolean }) {
  const t = useStrings(STR);
  const goal = Math.max(1, goalMin);
  const today = Math.max(0, stats.minutesToday);
  const streak = stats.weekStreak;

  let sub = t('subStart');
  if (today >= goal) sub = t('subGoalMet');
  else if (today > 0) sub = t('subAlmost', { n: Math.max(1, Math.ceil(goal - today - 1e-6)) });
  else if (streak > 0 && !stats.practicedThisWeek) sub = streak === 1 ? t('subKeepStreak1') : t('subKeepStreak', { n: streak });

  return (
    <header className="hm-head">
      <div className="hm-greet">
        <h1>{t(dayPart())}</h1>
        <p className="muted">{loading ? '\u00a0' : sub}</p>
      </div>
      <div className="hm-head-side">
        {loading ? (
          <>
            <span className="hm-pill hm-pill-skel skeleton" aria-hidden="true" />
            <span className="hm-pill hm-pill-skel skeleton" aria-hidden="true" />
          </>
        ) : (
          <>
            <StreakPill stats={stats} />
            <GoalPill today={today} goal={goal} />
          </>
        )}
        <button type="button" className="btn primary hm-add" onClick={() => navigate({ name: 'add' })}>
          <Plus size={22} strokeWidth={2.6} aria-hidden="true" />
          {t('add')}
        </button>
      </div>
    </header>
  );
}

/** Weekly streak flame (lit once this week has practice) with banked freezes. */
function StreakPill({ stats }: { stats: StatsView }) {
  const t = useStrings(STR);
  const streak = stats.weekStreak;
  const freezeText = stats.freezes === 1 ? t('freezeAria1') : t('freezesAria', { n: stats.freezes });
  return (
    <button
      type="button"
      className={`hm-pill hm-streak ${stats.practicedThisWeek ? 'lit' : ''}`}
      onClick={() => navigate({ name: 'progress' })}
      aria-label={t('streakAria', { n: streak }) + (stats.freezes > 0 ? ` ${freezeText}` : '')}
    >
      <span className="hm-flame" aria-hidden="true">
        <Flame size={26} strokeWidth={2.2} />
      </span>
      <span className="hm-pill-text">
        {streak > 0 ? (
          <>
            <strong className="hm-pill-num">{streak}</strong>
            <span className="hm-pill-label">{streak === 1 ? t('week') : t('weeks')}</span>
          </>
        ) : (
          <span className="hm-pill-label strong">{t('noStreak')}</span>
        )}
      </span>
      {stats.freezes > 0 && (
        <span className="hm-freezes" title={freezeText}>
          <Snowflake size={14} aria-hidden="true" />
          <span className="num">{stats.freezes}</span>
        </span>
      )}
    </button>
  );
}

/** Today's practice minutes against the daily goal. */
function GoalPill({ today, goal }: { today: number; goal: number }) {
  const t = useStrings(STR);
  const met = today >= goal;
  const shown = minutesLabel(today);
  return (
    <button
      type="button"
      className={`hm-pill hm-goal ${met ? 'met' : ''}`}
      onClick={() => navigate({ name: 'progress' })}
      aria-label={t('goalAria', { m: shown, g: goal })}
    >
      <ProgressRing value={Math.max(today / goal, today > 0 ? 0.04 : 0)} size={40} stroke={5} color={met ? 'var(--brass)' : 'var(--felt)'}>
        {met ? <Check size={18} strokeWidth={3} color="var(--brass-deep)" aria-hidden="true" /> : null}
      </ProgressRing>
      <span className="hm-pill-text">
        <strong className="hm-pill-num">
          {shown}
          <span className="hm-pill-of">/{goal} min</span>
        </strong>
        <span className="hm-pill-label">{t('today')}</span>
      </span>
    </button>
  );
}
