import { useMemo, useState } from 'react';
import { useLang, useStrings } from '../../i18n';
import { capitalize, dayKey } from '../home/dates';
import { lastDays, minutesLabel } from '../home/stats';
import './progress.css';

const STR = {
  nl: {
    title: 'Minuten per dag',
    sub: 'Laatste 14 dagen · gemiddeld {n} min',
    goal: 'Doel {n} min',
    todayMin: 'Vandaag {n} min',
    bar: '{date}: {m} minuten',
    goalMet: 'dagdoel gehaald',
    tableCaption: 'Oefenminuten van de laatste 14 dagen',
    date: 'Datum',
    minutes: 'Minuten',
  },
  en: {
    title: 'Minutes per day',
    sub: 'Last 14 days · average {n} min',
    goal: 'Goal {n} min',
    todayMin: 'Today {n} min',
    bar: '{date}: {m} minutes',
    goalMet: 'daily goal reached',
    tableCaption: 'Practice minutes over the last 14 days',
    date: 'Date',
    minutes: 'Minutes',
  },
};

const DAYS = 14;

function niceMax(v: number): number {
  const step = v <= 20 ? 5 : v <= 60 ? 10 : v <= 120 ? 20 : 30;
  return Math.max(step, Math.ceil(v / step) * step);
}

export function DailyMinutesChart({ days, goalMin, now }: { days: Record<string, number>; goalMin: number; now: Date }) {
  const t = useStrings(STR);
  const lang = useLang();
  const goal = Math.max(1, goalMin);
  const [sel, setSel] = useState<number | null>(null);

  const data = useMemo(
    () =>
      lastDays(DAYS, now).map((date, i) => {
        const min = Math.max(0, days[dayKey(date)] ?? 0);
        return { date, min, label: minutesLabel(min), today: i === DAYS - 1 };
      }),
    [days, now],
  );
  const max = niceMax(Math.max(goal * 1.25, ...data.map((d) => d.min)));
  const peak = data.reduce((best, d, i) => (d.min > data[best].min ? i : best), 0);
  const avg = minutesLabel(data.reduce((s, d) => s + d.min, 0) / DAYS);
  const today = data[DAYS - 1];

  const longFmt = useMemo(() => new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long' }), [lang]);
  const wdFmt = useMemo(() => new Intl.DateTimeFormat(lang, { weekday: 'narrow' }), [lang]);
  const label = (i: number) => {
    const d = data[i];
    const base = t('bar', { date: capitalize(longFmt.format(d.date)), m: d.label });
    return d.min >= goal ? `${base} · ${t('goalMet')}` : base;
  };

  return (
    <section className="card pad pg-card" aria-labelledby="pg-bars-title">
      <div className="pg-card-head">
        <div>
          <h2 id="pg-bars-title" className="pg-card-title">
            {t('title')}
          </h2>
          <p className="muted small">{t('sub', { n: avg })}</p>
        </div>
        <span className="pg-bars-legend">
          <span className="pg-goal-key" aria-hidden="true" />
          {t('goal', { n: goal })}
          <span className={`badge ${today.min >= goal ? 'brass' : 'felt'} num`}>{t('todayMin', { n: today.label })}</span>
        </span>
      </div>

      <div className="pg-bars" onPointerLeave={() => setSel(null)}>
        <div className="pg-bars-plot">
          <div className="pg-bars-goal" style={{ bottom: `${(goal / max) * 100}%` }} aria-hidden="true" />
          {data.map((d, i) => {
            // a short first practice still gets a visible sliver
            const h = d.min > 0 ? Math.max(2.5, (d.min / max) * 100) : 0;
            const showVal = d.min > 0 && (d.today || i === peak) && sel !== i;
            return (
              <button
                key={i}
                type="button"
                className={`pg-bar-col ${d.today ? 'today' : ''} ${d.min >= goal ? 'met' : ''} ${sel === i ? 'sel' : ''}`}
                aria-label={label(i)}
                onPointerEnter={(e) => e.pointerType === 'mouse' && setSel(i)}
                onFocus={() => setSel(i)}
                onBlur={() => setSel((s) => (s === i ? null : s))}
                onClick={() => setSel((s) => (s === i ? null : i))}
              >
                {d.min > 0 && <span className="pg-bar" style={{ height: `${h}%`, animationDelay: `${i * 30}ms` }} />}
                {showVal && (
                  <span className="pg-bar-val num" style={{ bottom: `${h}%` }} aria-hidden="true">
                    {d.label}
                  </span>
                )}
                {sel === i && (
                  <span className={`pg-bar-tip ${i < 3 ? 'start' : i > DAYS - 4 ? 'end' : ''}`} style={{ bottom: `${Math.min(h, 82)}%` }} aria-hidden="true">
                    <strong className="num">{d.label} min</strong>
                    <span>{capitalize(longFmt.format(d.date))}</span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="pg-bars-x" aria-hidden="true">
          {data.map((d, i) => (
            <span key={i} className={d.today ? 'today' : ''}>
              <b>{wdFmt.format(d.date).toUpperCase()}</b>
              <span className="num">{d.date.getDate()}</span>
            </span>
          ))}
        </div>
      </div>

      <table className="kl-vh">
        <caption>{t('tableCaption')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('date')}</th>
            <th scope="col">{t('minutes')}</th>
          </tr>
        </thead>
        <tbody>
          {data.map((d, i) => (
            <tr key={i}>
              <td>{capitalize(longFmt.format(d.date))}</td>
              <td>{d.label}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
