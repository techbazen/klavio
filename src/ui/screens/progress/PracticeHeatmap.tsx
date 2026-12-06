import { useMemo, useState, type PointerEvent } from 'react';
import { useLang, useStrings } from '../../i18n';
import { addDays, capitalize, dayKey, startOfDay, startOfWeek } from '../home/dates';
import { minutesLabel } from '../home/stats';
import './progress.css';

const STR = {
  nl: {
    title: 'Oefenkalender',
    sub: 'Laatste {n} weken',
    less: 'Minder',
    more: 'Meer',
    summary: '{n} oefendagen in de laatste {w} weken',
    summary1: '1 oefendag in de laatste {w} weken',
    summary0: 'Nog geen oefendagen. Je eerste dag kleurt hier een vakje in.',
    dayNone: '{date}: niet geoefend',
    dayMin: '{date}: {m} min',
    goalMet: 'dagdoel gehaald',
    hint: 'Tik op een dag voor details.',
    tableCaption: 'Oefenminuten per dag',
    date: 'Datum',
    minutes: 'Minuten',
  },
  en: {
    title: 'Practice calendar',
    sub: 'Last {n} weeks',
    less: 'Less',
    more: 'More',
    summary: '{n} practice days in the last {w} weeks',
    summary1: '1 practice day in the last {w} weeks',
    summary0: 'No practice days yet. Your first day will light up a square here.',
    dayNone: '{date}: no practice',
    dayMin: '{date}: {m} min',
    goalMet: 'daily goal reached',
    hint: 'Tap a day for details.',
    tableCaption: 'Practice minutes per day',
    date: 'Date',
    minutes: 'Minutes',
  },
};

const WEEKS = 20;

/** 0 none · 1 < half goal · 2 < goal · 3 goal reached · 4 double goal. */
export function heatLevel(min: number, goal: number): 0 | 1 | 2 | 3 | 4 {
  if (!(min > 0)) return 0;
  if (min < goal / 2) return 1;
  if (min < goal) return 2;
  if (min < goal * 2) return 3;
  return 4;
}

interface Cell {
  key: string;
  date: Date;
  min: number;
  level: 0 | 1 | 2 | 3 | 4;
  future: boolean;
  today: boolean;
}

export function PracticeHeatmap({ days, goalMin, now }: { days: Record<string, number>; goalMin: number; now: Date }) {
  const t = useStrings(STR);
  const lang = useLang();
  const goal = Math.max(1, goalMin);
  const [selected, setSelected] = useState<string | null>(null);

  const { columns, months, active } = useMemo(() => {
    const today = startOfDay(now);
    const first = addDays(startOfWeek(today), -7 * (WEEKS - 1));
    const cols: Cell[][] = [];
    let activeDays = 0;
    for (let w = 0; w < WEEKS; w++) {
      const col: Cell[] = [];
      for (let d = 0; d < 7; d++) {
        const date = addDays(first, w * 7 + d);
        const key = dayKey(date);
        const min = days[key] ?? 0;
        const future = date.getTime() > today.getTime();
        if (!future && min > 0) activeDays++;
        col.push({ key, date, min, level: future ? 0 : heatLevel(min, goal), future, today: key === dayKey(today) });
      }
      cols.push(col);
    }
    const fmt = new Intl.DateTimeFormat(lang, { month: 'short' });
    const labels: { col: number; text: string }[] = [];
    cols.forEach((col, i) => {
      // a month is labelled above the first week that starts (Monday) inside it
      const monday = col[0].date;
      if (monday.getDate() <= 7) labels.push({ col: i, text: fmt.format(monday).replace('.', '') });
    });
    if (!labels.length || labels[0].col >= 3) labels.unshift({ col: 0, text: fmt.format(cols[0][0].date).replace('.', '') });
    return { columns: cols, months: labels, active: activeDays };
  }, [days, goal, lang, now]);

  const dayFmt = useMemo(() => new Intl.DateTimeFormat(lang, { weekday: 'short', day: 'numeric', month: 'long' }), [lang]);
  const weekdayFmt = useMemo(() => new Intl.DateTimeFormat(lang, { weekday: 'short' }), [lang]);
  const dayNames = useMemo(() => columns[0].map((c) => capitalize(weekdayFmt.format(c.date).replace('.', ''))), [columns, weekdayFmt]);

  const selCell = selected ? columns.flat().find((c) => c.key === selected) : undefined;
  const describe = (c: Cell) => {
    const date = capitalize(dayFmt.format(c.date));
    if (!(c.min > 0)) return t('dayNone', { date });
    const base = t('dayMin', { date, m: minutesLabel(c.min) });
    return c.min >= goal ? `${base} · ${t('goalMet')}` : base;
  };

  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-day]');
    if (el?.dataset.day) setSelected(el.dataset.day);
  };

  const summary = active === 0 ? t('summary0') : active === 1 ? t('summary1', { w: WEEKS }) : t('summary', { n: active, w: WEEKS });
  const tableRows = columns.flat().filter((c) => !c.future && c.min > 0);

  return (
    <section className="card pad pg-card" aria-labelledby="pg-heat-title">
      <div className="pg-card-head">
        <div>
          <h2 id="pg-heat-title" className="pg-card-title">
            {t('title')}
          </h2>
          <p className="muted small">{t('sub', { n: WEEKS })}</p>
        </div>
        <div className="pg-legend" aria-hidden="true">
          <span>{t('less')}</span>
          {[0, 1, 2, 3, 4].map((l) => (
            <i key={l} className={`pg-heat-cell l${l}`} />
          ))}
          <span>{t('more')}</span>
        </div>
      </div>

      <div
        className="pg-heat"
        style={{ gridTemplateColumns: `auto repeat(${WEEKS}, minmax(0, 1fr))` }}
        onPointerOver={(e) => e.pointerType === 'mouse' && pick(e)}
        onPointerDown={pick}
        aria-hidden="true"
      >
        <span />
        {Array.from({ length: WEEKS }, (_, i) => {
          const m = months.find((x) => x.col === i);
          return (
            <span key={`m${i}`} className="pg-heat-month">
              {m?.text ?? ''}
            </span>
          );
        })}
        {dayNames.map((name, d) => (
          <HeatRow key={d} label={d % 2 === 0 ? name : ''} cells={columns.map((col) => col[d])} selected={selected} />
        ))}
      </div>

      <p className="pg-heat-detail" aria-live="polite">
        {selCell ? describe(selCell) : `${summary}${active > 0 ? ` · ${t('hint')}` : ''}`}
      </p>

      <table className="kl-vh">
        <caption>{t('tableCaption')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('date')}</th>
            <th scope="col">{t('minutes')}</th>
          </tr>
        </thead>
        <tbody>
          {tableRows.map((c) => (
            <tr key={c.key}>
              <td>{capitalize(dayFmt.format(c.date))}</td>
              <td>{minutesLabel(c.min)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function HeatRow({ label, cells, selected }: { label: string; cells: Cell[]; selected: string | null }) {
  return (
    <>
      <span className="pg-heat-day">{label}</span>
      {cells.map((c, i) => (
        <span
          key={c.key}
          data-day={c.future ? undefined : c.key}
          className={`pg-heat-cell l${c.level} ${c.future ? 'future' : ''} ${c.today ? 'today' : ''} ${selected === c.key ? 'sel' : ''}`}
          style={{ animationDelay: `${i * 18}ms` }}
        />
      ))}
    </>
  );
}
