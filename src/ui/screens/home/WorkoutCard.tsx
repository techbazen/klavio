import { Check, Dumbbell, Play } from 'lucide-react';
import { Cover, Stars } from '../../components/common';
import { useLang, useStrings } from '../../i18n';
import { HandsBadge } from './badges';
import { playStep, stepTitle } from './library';
import type { WorkoutItem } from './workout';
import './home.css';

const STR = {
  nl: {
    title: 'Dagelijkse workout',
    sub: 'Korte oefeningen voor je lastigste stukjes.',
    progress: '{done} van {total} gedaan',
    allDone: 'Workout klaar! Morgen staat er een nieuwe voor je klaar.',
    practise: 'Oefen {step} uit {song}',
    doneAria: '{step} uit {song}, vandaag geoefend. Nog een keer oefenen.',
    newStep: 'Nieuw',
  },
  en: {
    title: 'Daily workout',
    sub: 'Short exercises for your trickiest bits.',
    progress: '{done} of {total} done',
    allDone: 'Workout complete! A new one is waiting for you tomorrow.',
    practise: 'Practise {step} from {song}',
    doneAria: '{step} from {song}, practised today. Practise again.',
    newStep: 'New',
  },
};

export function WorkoutCard({ items }: { items: WorkoutItem[] }) {
  const t = useStrings(STR);
  const lang = useLang();
  const doneCount = items.filter((i) => i.done).length;
  const allDone = doneCount === items.length;

  return (
    <section className="card hm-workout" aria-labelledby="hm-workout-title">
      <div className="hm-workout-head">
        <span className="hm-workout-icon" aria-hidden="true">
          <Dumbbell size={22} strokeWidth={2.4} />
        </span>
        <div className="col" style={{ gap: 2, flex: 1 }}>
          <h2 id="hm-workout-title" className="hm-workout-title">
            {t('title')}
          </h2>
          <p className="muted small">{allDone ? t('allDone') : t('sub')}</p>
        </div>
        <span className={`hm-workout-count num ${allDone ? 'done' : ''}`} role="img" aria-label={t('progress', { done: doneCount, total: items.length })}>
          {doneCount}/{items.length}
        </span>
      </div>
      <ol className="hm-workout-list">
        {items.map((it) => {
          const name = stepTitle(it.step, lang);
          return (
            <li key={`${it.insight.song.id}|${it.step.key}`}>
              <button
                type="button"
                className={`hm-workout-item ${it.done ? 'done' : ''}`}
                onClick={() => playStep(it.insight.song.id, it.step, lang)}
                aria-label={it.done ? t('doneAria', { step: name, song: it.insight.song.title }) : t('practise', { step: name, song: it.insight.song.title })}
              >
                <Cover song={it.insight.song} w={160} h={110} className="hm-workout-cover" />
                <span className="hm-workout-text">
                  <strong>{name}</strong>
                  <span className="muted small">{it.insight.song.title}</span>
                  <span className="row" style={{ gap: 8 }}>
                    {it.result ? <Stars value={it.result.stars} size={14} /> : <span className="badge felt">{t('newStep')}</span>}
                    <HandsBadge hands={it.step.hands} compact={it.step.hands !== 'both'} />
                  </span>
                </span>
                <span className={`hm-workout-go ${it.done ? 'done' : ''}`} aria-hidden="true">
                  {it.done ? <Check size={22} strokeWidth={3} /> : <Play size={20} fill="currentColor" />}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
