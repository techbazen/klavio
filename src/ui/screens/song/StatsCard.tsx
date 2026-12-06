import { CalendarDays, Clock, Repeat, Target } from 'lucide-react';
import type { ReactNode } from 'react';
import type { SongProgress } from '../../../core/types';
import { ProgressRing } from '../../components/common';
import { formatPracticeTime, relativeDay } from './helpers';
import type { SongStrings } from './strings';

function Tile({ icon, label, value, accent }: { icon: ReactNode; label: string; value: ReactNode; accent?: string }) {
  return (
    <div className="sd-stat">
      <span className="sd-stat-icon" style={accent ? { color: accent } : undefined} aria-hidden="true">
        {icon}
      </span>
      <span className="sd-stat-text">
        <span className="sd-stat-value num">{value}</span>
        <span className="sd-stat-label">{label}</span>
      </span>
    </div>
  );
}

export function StatsCard({ progress, t }: { progress: SongProgress | undefined; t: SongStrings }) {
  const results = Object.values(progress?.best ?? {});
  const bestAcc = results.reduce((m, r) => Math.max(m, r.accuracy ?? 0), 0);
  const played = progress?.playCount ?? 0;
  const practice = progress?.totalPracticeSec ?? 0;
  const hasAny = played > 0 || practice > 0 || results.length > 0;

  return (
    <section className="card pad sd-stats" aria-labelledby="sd-stats-title">
      <h2 id="sd-stats-title">{t('statsTitle')}</h2>
      {!hasAny && <p className="muted sd-stats-empty">{t('statsEmpty')}</p>}
      <div className="sd-stat-grid">
        <div className="sd-stat">
          <span aria-hidden="true">
            <ProgressRing value={bestAcc} size={52} stroke={6} color={bestAcc >= 0.9 ? 'var(--brass)' : 'var(--right-deep)'}>
              <Target size={18} />
            </ProgressRing>
          </span>
          <span className="sd-stat-text">
            <span className="sd-stat-value num">{results.length ? `${Math.round(bestAcc * 100)}%` : t('dash')}</span>
            <span className="sd-stat-label">{t('bestAcc')}</span>
          </span>
        </div>
        <Tile icon={<Repeat size={24} />} label={t('timesPlayed')} value={played > 0 ? `${played}×` : t('dash')} accent="var(--left-deep)" />
        <Tile icon={<Clock size={24} />} label={t('practiceTime')} value={practice > 0 ? formatPracticeTime(practice, t) : t('dash')} accent="var(--felt)" />
        <Tile
          icon={<CalendarDays size={24} />}
          label={t('lastPlayed')}
          value={progress?.lastPlayedAt ? relativeDay(progress.lastPlayedAt, t) : t('never')}
          accent="var(--brass-deep)"
        />
      </div>
    </section>
  );
}
