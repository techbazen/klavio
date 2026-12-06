import { Clock, Flame, ListChecks, Snowflake, Timer, Trophy } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { useLang, useStrings } from '../../i18n';
import { formatPracticeTime, minutesLabel, type StatsView } from '../home/stats';
import './progress.css';

const STR = {
  nl: {
    streak: 'Weekreeks',
    weeks1: 'week',
    weeksN: 'weken',
    freezes: '{n} bevriezers over',
    freeze1: '1 bevriezer over',
    bestStreak: 'Record: {n} weken',
    bestStreak1: 'Record: 1 week',
    freezeHint: 'Elke 4 weken op rij verdien je een bevriezer. Die redt je reeks als je een week overslaat.',
    noStreak: 'Speel deze week om te starten',
    week: 'Deze week',
    weekGoal: 'Doel: {n} min per week',
    total: 'Totale oefentijd',
    activeDays1: 'op 1 dag',
    activeDaysN: 'op {n} dagen',
    mastered: 'Nummers geleerd',
    ofSongs: 'van {n} nummers',
    sessions: 'Sessies',
    avg: 'gem. {n} min per sessie',
    noSessions: 'nog geen sessies',
  },
  en: {
    streak: 'Week streak',
    weeks1: 'week',
    weeksN: 'weeks',
    freezes: '{n} freezes left',
    freeze1: '1 freeze left',
    bestStreak: 'Best: {n} weeks',
    bestStreak1: 'Best: 1 week',
    freezeHint: 'Every 4 weeks in a row earns a streak freeze. It saves your streak if you skip a week.',
    noStreak: 'Play this week to start',
    week: 'This week',
    weekGoal: 'Goal: {n} min per week',
    total: 'Total practice time',
    activeDays1: 'on 1 day',
    activeDaysN: 'on {n} days',
    mastered: 'Songs learned',
    ofSongs: 'of {n} songs',
    sessions: 'Sessions',
    avg: 'avg. {n} min per session',
    noSessions: 'no sessions yet',
  },
};

function Tile({
  icon,
  tone,
  label,
  value,
  unit,
  sub,
  index,
}: {
  icon: ReactNode;
  tone: string;
  label: string;
  value: ReactNode;
  unit?: string;
  sub: ReactNode;
  index: number;
}) {
  return (
    <div className="card pg-kpi" style={{ '--i': index } as CSSProperties}>
      <span className={`pg-kpi-icon ${tone}`} aria-hidden="true">
        {icon}
      </span>
      <span className="pg-kpi-label">{label}</span>
      <span className="pg-kpi-value">
        {value}
        {unit && <span className="pg-kpi-unit"> {unit}</span>}
      </span>
      <span className="pg-kpi-sub">{sub}</span>
    </div>
  );
}

export function KpiRow({
  stats,
  goalMin,
  mastered,
  songCount,
  loading,
}: {
  stats: StatsView;
  goalMin: number;
  mastered: number;
  songCount: number;
  loading: boolean;
}) {
  const t = useStrings(STR);
  const lang = useLang();

  if (loading) {
    return (
      <div className="pg-kpis" aria-hidden="true">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="card pg-kpi">
            <span className="skeleton" style={{ width: 40, height: 40, borderRadius: 12 }} />
            <span className="skeleton" style={{ width: '60%', height: 13, marginTop: 6 }} />
            <span className="skeleton" style={{ width: '45%', height: 30, marginTop: 4 }} />
            <span className="skeleton" style={{ width: '70%', height: 12, marginTop: 4 }} />
          </div>
        ))}
      </div>
    );
  }

  const streakSub =
    stats.freezes > 0 ? (
      <span className="pg-freeze" title={t('freezeHint')}>
        <Snowflake size={13} aria-hidden="true" />
        {stats.freezes === 1 ? t('freeze1') : t('freezes', { n: stats.freezes })}
      </span>
    ) : stats.weekStreak === 0 ? (
      t('noStreak')
    ) : stats.bestWeekStreak === 1 ? (
      t('bestStreak1')
    ) : (
      t('bestStreak', { n: stats.bestWeekStreak })
    );

  const totalSessions = stats.sessionsCount;
  const avgMin = totalSessions > 0 ? minutesLabel(stats.totalPracticeSec / 60 / totalSessions) : '0';

  return (
    <div className="pg-kpis">
      <Tile
        icon={<Flame size={22} strokeWidth={2.4} />}
        index={0}
        tone={stats.practicedThisWeek ? 'flame lit' : 'flame'}
        label={t('streak')}
        value={stats.weekStreak}
        unit={stats.weekStreak === 1 ? t('weeks1') : t('weeksN')}
        sub={streakSub}
      />
      <Tile
        icon={<Timer size={22} strokeWidth={2.4} />}
        index={1}
        tone="felt"
        label={t('week')}
        value={minutesLabel(stats.minutesThisWeek)}
        unit="min"
        sub={t('weekGoal', { n: goalMin * 7 })}
      />
      <Tile
        icon={<Clock size={22} strokeWidth={2.4} />}
        index={2}
        tone="ink"
        label={t('total')}
        value={formatPracticeTime(stats.totalPracticeSec, lang)}
        sub={stats.activeDays === 1 ? t('activeDays1') : t('activeDaysN', { n: stats.activeDays })}
      />
      <Tile
        icon={<Trophy size={22} strokeWidth={2.4} />}
        index={3}
        tone="brass"
        label={t('mastered')}
        value={mastered}
        sub={t('ofSongs', { n: songCount })}
      />
      <Tile
        icon={<ListChecks size={22} strokeWidth={2.4} />}
        index={4}
        tone="plain"
        label={t('sessions')}
        value={totalSessions}
        sub={totalSessions > 0 ? t('avg', { n: avgMin }) : t('noSessions')}
      />
    </div>
  );
}
