/** Local-calendar date helpers (weeks start on Monday, keys are local 'YYYY-MM-DD'). */

const DAY_MS = 86_400_000;

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function parseDayKey(key: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/** Monday 00:00 (local) of the week that contains `d`. */
export function startOfWeek(d: Date): Date {
  const s = startOfDay(d);
  return addDays(s, -((s.getDay() + 6) % 7));
}

/** Whole calendar days from `a` to `b` (DST-safe). */
export function dayDiff(a: Date, b: Date): number {
  return Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / DAY_MS);
}

export function capitalize(s: string): string {
  return s ? s.charAt(0).toLocaleUpperCase() + s.slice(1) : s;
}

/** "Vandaag · 14:05", "Gisteren", "3 dagen geleden", "12 okt." */
export function relativeDay(ts: number, lang: string, now: Date = new Date()): string {
  const when = new Date(ts);
  const diff = dayDiff(when, now);
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  if (diff <= 0) {
    const time = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(when);
    return `${capitalize(rtf.format(0, 'day'))} · ${time}`;
  }
  if (diff < 7) return capitalize(rtf.format(-diff, 'day'));
  const sameYear = when.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' }).format(when);
}

/** Local hour bucket for the greeting. */
export function dayPart(d: Date = new Date()): 'morning' | 'afternoon' | 'evening' {
  const h = d.getHours();
  if (h >= 5 && h < 12) return 'morning';
  if (h >= 12 && h < 18) return 'afternoon';
  return 'evening';
}
