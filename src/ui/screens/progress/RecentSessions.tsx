import { ChevronDown, ChevronRight, CircleAlert, History, Music, RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { PracticeSessionLog, Song } from '../../../core/types';
import { Cover, Stars, formatDuration } from '../../components/common';
import { useLang, useStrings } from '../../i18n';
import { navigate } from '../../router';
import { HandsBadge, ModeBadge } from '../home/badges';
import { relativeDay } from '../home/dates';
import { starsFor } from '../../../practice/scoring';
import './progress.css';

const STR = {
  nl: {
    title: 'Recente sessies',
    count1: '1 sessie',
    countN: '{n} sessies',
    deleted: 'Verwijderd nummer',
    accuracy: 'nauwkeurig',
    listenOnly: 'geluisterd',
    freeOnly: 'geoefend, zonder score',
    more: 'Toon meer',
    emptyT: 'Nog geen sessies',
    emptyS: 'Speel je eerste nummer: je sessies verschijnen hier, met sterren en nauwkeurigheid.',
    toSongs: 'Naar mijn nummers',
    errorT: 'Sessies konden niet worden geladen',
    retry: 'Opnieuw proberen',
    duration: 'Duur',
  },
  en: {
    title: 'Recent sessions',
    count1: '1 session',
    countN: '{n} sessions',
    deleted: 'Deleted song',
    accuracy: 'accuracy',
    listenOnly: 'listened',
    freeOnly: 'practised, no score',
    more: 'Show more',
    emptyT: 'No sessions yet',
    emptyS: 'Play your first song: your sessions show up here, with stars and accuracy.',
    toSongs: 'Go to my songs',
    errorT: 'Sessions couldn’t be loaded',
    retry: 'Try again',
    duration: 'Duration',
  },
};

const PAGE = 8;

export function RecentSessions({
  sessions,
  songs,
  error,
  onRetry,
  now,
}: {
  sessions: PracticeSessionLog[] | undefined;
  songs: Song[] | undefined;
  error: boolean;
  onRetry: () => void;
  now: Date;
}) {
  const t = useStrings(STR);
  const lang = useLang();
  const [limit, setLimit] = useState(PAGE);
  const byId = useMemo(() => new Map((songs ?? []).map((s) => [s.id, s])), [songs]);

  const head = (
    <div className="pg-card-head">
      <div className="row" style={{ gap: 10, alignItems: 'baseline' }}>
        <h2 id="pg-sessions-title" className="pg-card-title">
          {t('title')}
        </h2>
        {sessions && sessions.length > 0 && (
          <span className="muted small num">{sessions.length === 1 ? t('count1') : t('countN', { n: sessions.length })}</span>
        )}
      </div>
    </div>
  );

  let body;
  if (error) {
    body = (
      <div className="pg-state" role="alert">
        <span className="pg-state-icon felt" aria-hidden="true">
          <CircleAlert size={28} />
        </span>
        <h3>{t('errorT')}</h3>
        <button type="button" className="btn" onClick={onRetry}>
          <RefreshCw size={18} aria-hidden="true" />
          {t('retry')}
        </button>
      </div>
    );
  } else if (!sessions) {
    body = (
      <ul className="pg-sessions" aria-hidden="true">
        {Array.from({ length: 4 }, (_, i) => (
          <li key={i} className="pg-session skel">
            <span className="skeleton" style={{ width: 72, height: 50, borderRadius: 10 }} />
            <span className="col" style={{ gap: 6, flex: 1 }}>
              <span className="skeleton" style={{ height: 16, width: '50%' }} />
              <span className="skeleton" style={{ height: 12, width: '30%' }} />
            </span>
          </li>
        ))}
      </ul>
    );
  } else if (sessions.length === 0) {
    body = (
      <div className="pg-state">
        <span className="pg-state-icon" aria-hidden="true">
          <History size={28} />
        </span>
        <h3>{t('emptyT')}</h3>
        <p className="muted">{t('emptyS')}</p>
        <button type="button" className="btn primary" onClick={() => navigate({ name: 'home' })}>
          <Music size={18} aria-hidden="true" />
          {t('toSongs')}
        </button>
      </div>
    );
  } else {
    body = (
      <>
        <ul className="pg-sessions">
          {sessions.slice(0, limit).map((s) => {
            const song = byId.get(s.songId);
            const title = song?.title ?? t('deleted');
            const when = relativeDay(s.startedAt, lang, now);
            const listen = s.mode === 'listen';
            // practised on a real piano without listening: nothing was scored
            const unscored = !listen && !(s.notesTotal > 0);
            const pct = Math.round(s.accuracy * 100);
            return (
              <li key={s.id}>
                <button
                  type="button"
                  className="pg-session"
                  disabled={!song}
                  onClick={() => song && navigate({ name: 'song', id: song.id })}
                >
                  {song ? (
                    <Cover song={song} w={160} h={110} className="pg-session-cover" />
                  ) : (
                    <span className="pg-session-cover pg-session-nocover" aria-hidden="true">
                      <Music size={20} />
                    </span>
                  )}
                  <span className="pg-session-main">
                    <strong>{title}</strong>
                    <span className="muted small">{when}</span>
                  </span>
                  <span className="pg-session-badges">
                    <ModeBadge mode={s.mode} />
                    <HandsBadge hands={s.hands} compact={s.hands !== 'both'} />
                  </span>
                  <span className="pg-session-score">
                    {listen ? (
                      <span className="muted small">{t('listenOnly')}</span>
                    ) : unscored ? (
                      <span className="muted small">{t('freeOnly')}</span>
                    ) : (
                      <>
                        <Stars value={starsFor(s.accuracy)} size={16} />
                        <span className="small">
                          <b className="num">{pct}%</b> <span className="muted">{t('accuracy')}</span>
                        </span>
                      </>
                    )}
                  </span>
                  <span className="pg-session-dur num" title={t('duration')}>
                    {formatDuration(s.durationSec)}
                  </span>
                  <ChevronRight size={20} className="pg-session-chev" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
        {sessions.length > limit && (
          <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
            <button type="button" className="btn" onClick={() => setLimit((l) => l + PAGE * 2)}>
              <ChevronDown size={18} aria-hidden="true" />
              {t('more')}
            </button>
          </div>
        )}
      </>
    );
  }

  return (
    <section className="card pad pg-card" aria-labelledby="pg-sessions-title">
      {head}
      {body}
    </section>
  );
}
