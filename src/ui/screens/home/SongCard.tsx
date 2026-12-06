import { Clock, Heart } from 'lucide-react';
import type { CSSProperties } from 'react';
import { Cover, DifficultyDots, ProgressRing, Stars, formatDuration } from '../../components/common';
import { useStrings } from '../../i18n';
import { navigate } from '../../router';
import { SongHandsBadges } from './badges';
import { MASTERED, type SongInsight } from './insights';
import './home.css';

const STR = {
  nl: {
    fav: 'Favoriet',
    favAria: 'Favoriet: {title}',
    unknownArtist: 'Onbekende artiest',
    new: 'Nieuw',
    mine: 'Eigen',
    mastered: 'Geleerd',
    masteryAria: '{n}% beheerst',
    open: '{title} van {artist} openen',
  },
  en: {
    fav: 'Favourite',
    favAria: 'Favourite: {title}',
    unknownArtist: 'Unknown artist',
    new: 'New',
    mine: 'Mine',
    mastered: 'Learned',
    masteryAria: '{n}% mastered',
    open: 'Open {title} by {artist}',
  },
};

export function SongCard({
  insight,
  favorite,
  onToggleFavorite,
  index,
}: {
  insight: SongInsight;
  favorite: boolean;
  onToggleFavorite: () => void;
  index: number;
}) {
  const t = useStrings(STR);
  const { song, mastery, bestStars, started, hands, durationSec } = insight;
  const artist = song.artist?.trim() || t('unknownArtist');
  const pct = Math.round(mastery * 100);
  const learned = mastery >= MASTERED;

  return (
    <article className="card hm-card" style={{ '--i': Math.min(index, 12) } as CSSProperties}>
      <button
        type="button"
        className="hm-card-hit"
        aria-label={t('open', { title: song.title, artist })}
        onClick={() => navigate({ name: 'song', id: song.id })}
      />
      <div className="hm-card-cover">
        <Cover song={song} w={440} h={280} />
        {song.source !== 'builtin' && <span className="hm-cover-tag">{t('mine')}</span>}
        <span className="hm-cover-time num">
          <Clock size={13} strokeWidth={2.4} aria-hidden="true" />
          {formatDuration(durationSec)}
        </span>
        {started ? (
          <span className="hm-card-ring" role="img" aria-label={t('masteryAria', { n: pct })}>
            <ProgressRing value={mastery} size={46} stroke={5} color={learned ? 'var(--brass)' : 'var(--right-deep)'}>
              {pct}
              <small>%</small>
            </ProgressRing>
          </span>
        ) : (
          <span className="hm-card-new">{t('new')}</span>
        )}
      </div>
      <div className={`hm-card-body ${started ? '' : 'is-new'}`}>
        <h3 className="hm-card-title">{song.title}</h3>
        <p className="hm-card-artist muted small">{artist}</p>
        <div className="hm-card-meta">
          <DifficultyDots value={song.difficulty} />
          <Stars value={bestStars} size={16} />
        </div>
        <div className="hm-card-meta">
          <SongHandsBadges hands={hands} />
          {learned && <span className="badge brass">{t('mastered')}</span>}
        </div>
      </div>
      <button
        type="button"
        className={`hm-fav ${favorite ? 'on' : ''}`}
        aria-pressed={favorite}
        aria-label={t('favAria', { title: song.title })}
        title={t('fav')}
        onClick={onToggleFavorite}
      >
        <Heart size={22} strokeWidth={2.4} fill={favorite ? 'currentColor' : 'none'} aria-hidden="true" />
      </button>
    </article>
  );
}

export function SongCardSkeleton() {
  return (
    <div className="card hm-card hm-card-skel" aria-hidden="true">
      <div className="skeleton" style={{ aspectRatio: '440 / 280', borderRadius: 0 }} />
      <div className="hm-card-body">
        <div className="skeleton" style={{ height: 20, width: '72%' }} />
        <div className="skeleton" style={{ height: 14, width: '46%', marginTop: 8 }} />
        <div className="skeleton" style={{ height: 14, width: '60%', marginTop: 14 }} />
      </div>
    </div>
  );
}
