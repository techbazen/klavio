import { Coffee, Flame, Leaf, Rocket, Target } from 'lucide-react';
import type { ReactNode } from 'react';
import { useStrings } from '../../i18n';
import { GOAL_STR } from './strings';
import './shared.css';

export const GOAL_OPTIONS = [5, 10, 15, 20, 30] as const;

const META: Record<(typeof GOAL_OPTIONS)[number], { key: 'g5' | 'g10' | 'g15' | 'g20' | 'g30'; icon: ReactNode }> = {
  5: { key: 'g5', icon: <Coffee size={20} /> },
  10: { key: 'g10', icon: <Leaf size={20} /> },
  15: { key: 'g15', icon: <Target size={20} /> },
  20: { key: 'g20', icon: <Flame size={20} /> },
  30: { key: 'g30', icon: <Rocket size={20} /> },
};

/** Daily goal tiles: 5 / 10 / 15 / 20 / 30 minutes. */
export function GoalPicker({ value, onChange }: { value: number; onChange: (min: number) => void }) {
  const t = useStrings(GOAL_STR);
  return (
    <div className="gp-cq">
    <div className="gp-grid" role="radiogroup">
      {GOAL_OPTIONS.map((n) => {
        const on = value === n;
        const label = t(META[n].key);
        return (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={t('goalAria', { n, label })}
            className={`gp-tile ${on ? 'on' : ''}`}
            onClick={() => onChange(n)}
          >
            <span className="gp-ico" aria-hidden="true">
              {META[n].icon}
            </span>
            <span className="gp-num num">{n}</span>
            <span className="gp-min">{t('min')}</span>
            <span className="gp-label">{label}</span>
          </button>
        );
      })}
    </div>
    </div>
  );
}
