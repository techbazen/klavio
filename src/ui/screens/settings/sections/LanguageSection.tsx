import { Check } from 'lucide-react';
import { useAppStore } from '../../../appStore';
import { useStrings } from '../../../i18n';
import { updateSettings } from '../persist';
import { S } from '../strings';
import { Group, SectionHead } from '../ui';
import '../shared.css';

const LANGS = [
  { code: 'nl', mono: 'NL', key: 'langNl' },
  { code: 'en', mono: 'EN', key: 'langEn' },
] as const;

/** Language picker; also used by onboarding. */
export function LanguageCards({ compact = false }: { compact?: boolean }) {
  const t = useStrings(S);
  const lang = useAppStore((s) => s.settings.language);
  return (
    <div className={`lg-grid ${compact ? 'compact' : ''}`} role="radiogroup">
      {LANGS.map((l) => {
        const on = lang === l.code;
        return (
          <button
            key={l.code}
            type="button"
            role="radio"
            aria-checked={on}
            lang={l.code}
            className={`lg-card ${on ? 'on' : ''}`}
            onClick={() => updateSettings({ language: l.code })}
          >
            <span className="lg-mono" aria-hidden="true">
              {l.mono}
            </span>
            <span className="lg-name">{t(l.key)}</span>
            {on && (
              <span className="lg-check" aria-hidden="true">
                <Check size={16} strokeWidth={3} />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function LanguageSection({ headingId }: { headingId: string }) {
  const t = useStrings(S);
  return (
    <div className="st-section">
      <SectionHead id={headingId} title={t('langTitle')} sub={t('langSub')} />
      <Group>
        <LanguageCards />
      </Group>
    </div>
  );
}
