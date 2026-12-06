import { ChevronLeft, Library, SearchX } from 'lucide-react';
import { navigate, useRouter } from '../../router';
import type { SongStrings } from './strings';

export function BackButton({ t }: { t: SongStrings }) {
  return (
    <button type="button" className="btn ghost sm sd-back" onClick={() => useRouter.getState().back({ name: 'home' })}>
      <ChevronLeft size={20} aria-hidden="true" />
      {t('back')}
    </button>
  );
}

export function SongDetailSkeleton({ t }: { t: SongStrings }) {
  return (
    <div className="page sd-page" aria-busy="true">
      <BackButton t={t} />
      <span className="sd-sr" role="status">
        {t('loading')}
      </span>
      <div className="sd-hero" aria-hidden="true">
        <div className="sd-cover-wrap">
          <div className="skeleton sd-cover" style={{ aspectRatio: '600 / 420' }} />
        </div>
        <div className="sd-hero-info">
          <div className="skeleton" style={{ width: 120, height: 22 }} />
          <div className="skeleton" style={{ width: '78%', height: 44 }} />
          <div className="skeleton" style={{ width: '42%', height: 22 }} />
          <div className="row wrap" style={{ gap: 8 }}>
            {[88, 104, 64, 72, 96].map((w, i) => (
              <div key={i} className="skeleton" style={{ width: w, height: 34, borderRadius: 999 }} />
            ))}
          </div>
          <div className="row" style={{ gap: 12, marginTop: 8 }}>
            <div className="skeleton" style={{ width: 220, height: 60, borderRadius: 18 }} />
            <div className="skeleton" style={{ width: 48, height: 48, borderRadius: 14 }} />
            <div className="skeleton" style={{ width: 140, height: 48, borderRadius: 14 }} />
          </div>
        </div>
      </div>
      <div className="card pad" aria-hidden="true" style={{ marginTop: 28 }}>
        <div className="skeleton" style={{ width: 200, height: 28 }} />
        <div className="row" style={{ gap: 44, marginTop: 36, paddingBottom: 30 }}>
          {Array.from({ length: 7 }, (_, i) => (
            <div key={i} className="skeleton" style={{ width: 68, height: 68, borderRadius: '50%', flex: 'none', marginTop: i % 2 ? 24 : 0 }} />
          ))}
        </div>
      </div>
    </div>
  );
}

export function SongNotFound({ t }: { t: SongStrings }) {
  return (
    <div className="page sd-page">
      <BackButton t={t} />
      <div className="card sd-notfound">
        <span className="sd-notfound-icon" aria-hidden="true">
          <SearchX size={40} />
        </span>
        <h1>{t('nfTitle')}</h1>
        <p className="muted">{t('nfBody')}</p>
        <button type="button" className="btn primary big" onClick={() => navigate({ name: 'home' }, { replace: true })}>
          <Library size={22} aria-hidden="true" />
          {t('nfBack')}
        </button>
      </div>
    </div>
  );
}
