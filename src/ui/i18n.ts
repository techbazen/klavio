import { useAppStore } from './appStore';

export type Lang = 'nl' | 'en';
export type Dict = Record<string, string>;

/**
 * Per-screen dictionaries keep translations next to the UI that uses them:
 *   const STR = { nl: { title: 'Mijn nummers' }, en: { title: 'My songs' } };
 *   const t = useStrings(STR); t('title')
 * Placeholders: t('count', { n: 3 }) replaces {n}.
 */
export function useStrings<T extends Dict>(dicts: { nl: T; en: Partial<T> }) {
  const lang = useAppStore((s) => s.settings.language);
  return (key: keyof T & string, vars?: Record<string, string | number>) => fmt(dicts, lang, key, vars);
}

export function fmt<T extends Dict>(dicts: { nl: T; en: Partial<T> }, lang: Lang, key: keyof T & string, vars?: Record<string, string | number>): string {
  let s: string = (lang === 'en' ? dicts.en[key] : undefined) ?? dicts.nl[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

export function useLang(): Lang {
  return useAppStore((s) => s.settings.language);
}
