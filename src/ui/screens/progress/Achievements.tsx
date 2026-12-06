import {
  CalendarCheck,
  Check,
  FilePlus,
  Flame,
  Gauge,
  Gem,
  Hourglass,
  Library,
  Lock,
  Piano,
  Play,
  Star,
  Target,
  Trophy,
  type LucideIcon,
} from 'lucide-react';
import type { CSSProperties } from 'react';
import { useLang, useStrings } from '../../i18n';
import type { Achievement, AchievementId } from './achievementRules';
import './progress.css';

const STR = {
  nl: {
    title: 'Prestaties',
    count: '{n} van {total} behaald',
    earned: 'Behaald',
    locked: 'Nog niet behaald',
    firstImportT: 'Eerste nummer toegevoegd',
    firstImportD: 'Voeg een eigen nummer toe: MIDI, MusicXML, ABC of zelf ingespeeld.',
    firstSessionT: 'Eerste noten',
    firstSessionD: 'Rond je eerste oefensessie af.',
    threeStarsT: 'Eerste 3 sterren',
    threeStarsD: 'Haal 3 sterren op een oefenstap.',
    bothHandsT: 'Beide handen',
    bothHandsD: 'Speel een stuk met twee handen tegelijk.',
    dailyGoalT: 'Dagdoel gehaald',
    dailyGoalD: 'Oefen {goal} minuten op één dag.',
    fiveDaysT: '5 dagen op rij',
    fiveDaysD: 'Oefen vijf dagen achter elkaar.',
    fullTempoT: 'Tempo 100%',
    fullTempoD: 'Speel op volle snelheid met minstens 80% nauwkeurigheid.',
    firstMasteredT: 'Eerste nummer geleerd',
    firstMasteredD: 'Beheers een nummer voor 90% of meer.',
    fourWeeksT: '4 weken op rij',
    fourWeeksD: 'Oefen vier weken achter elkaar, minstens één keer per week.',
    flawlessT: 'Foutloos',
    flawlessD: 'Speel een sessie van 20+ noten zonder één fout.',
    tenHoursT: '10 uur geoefend',
    tenHoursD: 'Oefen in totaal tien uur.',
    collectorT: 'Verzamelaar',
    collectorD: 'Voeg vijf eigen nummers toe.',
  },
  en: {
    title: 'Achievements',
    count: '{n} of {total} earned',
    earned: 'Earned',
    locked: 'Not earned yet',
    firstImportT: 'First song added',
    firstImportD: 'Add a song of your own: MIDI, MusicXML, ABC or recorded.',
    firstSessionT: 'First notes',
    firstSessionD: 'Finish your first practice session.',
    threeStarsT: 'First 3 stars',
    threeStarsD: 'Get 3 stars on a practice step.',
    bothHandsT: 'Both hands',
    bothHandsD: 'Play a part with both hands together.',
    dailyGoalT: 'Daily goal reached',
    dailyGoalD: 'Practise {goal} minutes in one day.',
    fiveDaysT: '5 days in a row',
    fiveDaysD: 'Practise five days in a row.',
    fullTempoT: 'Tempo 100%',
    fullTempoD: 'Play at full speed with at least 80% accuracy.',
    firstMasteredT: 'First song mastered',
    firstMasteredD: 'Master a song to 90% or more.',
    fourWeeksT: '4 weeks in a row',
    fourWeeksD: 'Practise at least once a week for four weeks.',
    flawlessT: 'Flawless',
    flawlessD: 'Play a session of 20+ notes without a single mistake.',
    tenHoursT: '10 hours practised',
    tenHoursD: 'Practise ten hours in total.',
    collectorT: 'Collector',
    collectorD: 'Add five songs of your own.',
  },
};

const ICONS: Record<AchievementId, LucideIcon> = {
  firstImport: FilePlus,
  firstSession: Play,
  threeStars: Star,
  bothHands: Piano,
  dailyGoal: Target,
  fiveDays: CalendarCheck,
  fullTempo: Gauge,
  firstMastered: Trophy,
  fourWeeks: Flame,
  flawless: Gem,
  tenHours: Hourglass,
  collector: Library,
};

export function Achievements({ items, goalMin }: { items: Achievement[] | undefined; goalMin: number }) {
  const t = useStrings(STR);
  const lang = useLang();
  const earned = items?.filter((a) => a.earned).length ?? 0;
  const total = items?.length ?? 12;

  return (
    <section className="card pad pg-card" aria-labelledby="pg-ach-title">
      <div className="pg-card-head">
        <div>
          <h2 id="pg-ach-title" className="pg-card-title">
            {t('title')}
          </h2>
          {items && <p className="muted small">{t('count', { n: earned, total })}</p>}
        </div>
        {items && (
          <span className="pg-ach-meter" aria-hidden="true">
            <span style={{ width: `${(earned / Math.max(1, total)) * 100}%` }} />
          </span>
        )}
      </div>
      <ul className="pg-ach-grid">
        {!items
          ? Array.from({ length: 8 }, (_, i) => (
              <li key={i} className="pg-ach" aria-hidden="true">
                <span className="skeleton" style={{ width: 56, height: 56, borderRadius: 28 }} />
                <span className="col" style={{ gap: 6, flex: 1 }}>
                  <span className="skeleton" style={{ height: 14, width: '70%' }} />
                  <span className="skeleton" style={{ height: 12, width: '90%' }} />
                </span>
              </li>
            ))
          : items.map((a, i) => {
              const Icon = ICONS[a.id];
              const title = t(`${a.id}T` as const);
              const desc = t(`${a.id}D` as const, { goal: goalMin });
              const ratio = Math.max(0, Math.min(1, a.cur / a.target));
              const showMeter = !a.earned && a.target > 1 && a.cur > 0;
              return (
                <li key={a.id} className={`pg-ach ${a.earned ? 'earned' : 'locked'}`} style={{ '--i': i } as CSSProperties}>
                  <span className="pg-medal" aria-hidden="true">
                    <Icon size={26} strokeWidth={2.2} />
                    <span className="pg-medal-corner">{a.earned ? <Check size={12} strokeWidth={3.4} /> : <Lock size={11} strokeWidth={2.8} />}</span>
                  </span>
                  <span className="pg-ach-text">
                    <strong>{title}</strong>
                    <span className="kl-vh">{a.earned ? t('earned') : t('locked')}.</span>
                    <span className="pg-ach-desc">{desc}</span>
                    {showMeter && (
                      <span className="pg-ach-progress">
                        <span className="pg-ach-bar" aria-hidden="true">
                          <span style={{ width: `${ratio * 100}%` }} />
                        </span>
                        <span className="num small">{formatProgress(a, lang)}</span>
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
      </ul>
    </section>
  );
}

/** "6% / 90%", "1,5 / 10 u", "6 / 10 min", "2 / 5". */
function formatProgress(a: Achievement, lang: 'nl' | 'en'): string {
  const v = Math.min(a.cur, a.target);
  const num = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  switch (a.id) {
    case 'firstMastered':
      return `${num.format(v)}% / ${num.format(a.target)}%`;
    case 'tenHours':
      return `${num.format(v)} / ${num.format(a.target)} ${lang === 'en' ? 'h' : 'u'}`;
    case 'dailyGoal':
      return `${num.format(v)} / ${num.format(a.target)} min`;
    default:
      return `${num.format(v)} / ${num.format(a.target)}`;
  }
}
