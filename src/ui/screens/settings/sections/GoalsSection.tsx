import { Trophy } from 'lucide-react';
import { useAppStore } from '../../../appStore';
import { ProgressRing } from '../../../components/common';
import { useStats } from '../../../data';
import { useStrings } from '../../../i18n';
import { GoalPicker } from '../GoalPicker';
import { updateSettings } from '../persist';
import { S } from '../strings';
import { Group, SectionHead } from '../ui';

export function GoalsSection({ headingId }: { headingId: string }) {
  const t = useStrings(S);
  const goal = useAppStore((s) => s.settings.dailyGoalMin);
  const stats = useStats();
  const today = stats ? Math.floor(stats.minutesToday) : null;
  const done = today != null && today >= goal;

  return (
    <div className="st-section">
      <SectionHead id={headingId} title={t('goalTitle')} sub={t('goalSub')} />
      <Group title={t('goalDaily')}>
        <GoalPicker value={goal} onChange={(n) => updateSettings({ dailyGoalMin: n })} />
        <div className={`gl-today ${done ? 'done' : ''}`}>
          {today == null ? (
            <>
              <span className="skeleton" style={{ width: 56, height: 56, borderRadius: 28 }} aria-hidden="true" />
              <span className="skeleton" style={{ width: 180, height: 18 }} aria-hidden="true" />
            </>
          ) : (
            <>
              <ProgressRing value={today / goal} size={56} stroke={6} color={done ? 'var(--brass)' : 'var(--right-deep)'}>
                {done ? <Trophy size={20} color="var(--brass-deep)" aria-hidden="true" /> : today}
              </ProgressRing>
              <span className="gl-today-text">{done ? t('goalDone') : t('goalToday', { n: today, goal })}</span>
            </>
          )}
        </div>
      </Group>
    </div>
  );
}
