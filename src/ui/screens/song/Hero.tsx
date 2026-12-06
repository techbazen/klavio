import { Clock, Copy, EighthNote, EighthNotes, Heart, KeyboardMusic, Metronome, Pencil, Play, Trophy } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Song } from '../../../core/types';
import { Cover, DifficultyDots, ProgressRing, formatDuration } from '../../components/common';
import { initialBpm, keyLabel, levelKey, mainTimeSig, songSeconds, sourceKey } from './helpers';
import type { SongStrings } from './strings';

export type CtaKind = 'start' | 'continue' | 'perform';

interface HeroProps {
  song: Song;
  t: SongStrings;
  mastery: number;
  favorite: boolean;
  favBusy: boolean;
  cta: { kind: CtaKind; caption: string };
  onCta: () => void;
  onFavorite: () => void;
  onEdit: () => void;
}

export function Hero({ song, t, mastery, favorite, favBusy, cta, onCta, onFavorite, onEdit }: HeroProps) {
  const builtin = song.source === 'builtin';
  const ts = mainTimeSig(song);
  let right = 0;
  for (const n of song.notes) if (n.hand === 'R') right++;
  const left = song.notes.length - right;
  const pct = Math.round(mastery * 100);
  const ctaLabel = cta.kind === 'start' ? t('ctaStart') : cta.kind === 'continue' ? t('ctaContinue') : t('ctaPerform');

  const facts: { icon: ReactNode; label: string; value: string }[] = [
    { icon: <Metronome size={17} aria-hidden="true" />, label: t('aTempo'), value: t('bpm', { n: initialBpm(song) }) },
    { icon: <KeyboardMusic size={17} aria-hidden="true" />, label: t('aKey'), value: keyLabel(song, t) },
    { icon: <EighthNotes size={17} aria-hidden="true" />, label: t('aTime'), value: ts ? `${ts.num}/${ts.den}` : '4/4' },
    { icon: <Clock size={17} aria-hidden="true" />, label: t('aDuration'), value: formatDuration(songSeconds(song)) },
    { icon: <EighthNote size={17} aria-hidden="true" />, label: t('aNotes'), value: t('notes', { n: song.notes.length }) },
  ];

  return (
    <section className="sd-hero" aria-labelledby="sd-title">
      <div className="sd-cover-wrap">
        <Cover song={song} w={600} h={420} className="sd-cover" />
        <span className="sd-cover-mastery" aria-hidden="true">
          <ProgressRing value={mastery} size={58} stroke={6} color={mastery >= 1 ? 'var(--brass)' : 'var(--right)'}>
            {mastery >= 1 ? <Trophy size={20} color="var(--brass)" /> : `${pct}%`}
          </ProgressRing>
        </span>
      </div>

      <div className="sd-hero-info">
        <div className="sd-kicker">
          <span className={`badge ${builtin ? 'brass' : 'felt'}`}>
            <span className="sd-sr">{t('aSource')}: </span>
            {t(sourceKey(song.source))}
          </span>
          <span className="sd-level" title={`${t('aLevel')}: ${song.difficulty}/10`}>
            <DifficultyDots value={song.difficulty} />
            <span>{t(levelKey(song.difficulty))}</span>
          </span>
        </div>

        <h1 id="sd-title" className="sd-title">
          {song.title}
        </h1>
        <p className="sd-artist">{song.artist?.trim() || t('unknownArtist')}</p>

        <ul className="sd-facts">
          {facts.map((f) => (
            <li key={f.label} className="sd-fact" title={f.label}>
              {f.icon}
              <span className="sd-sr">{f.label}: </span>
              <span className="num">{f.value}</span>
            </li>
          ))}
        </ul>

        {song.notes.length > 0 && (
          <div className="sd-hand-badges">
            <span className="badge right">
              <span className="sd-dot right" aria-hidden="true" />
              {t('rightNotes', { n: right })}
            </span>
            <span className="badge left">
              <span className="sd-dot left" aria-hidden="true" />
              {t('leftNotes', { n: left })}
            </span>
          </div>
        )}

        {song.notesText?.trim() && (
          <p className="sd-notes-text" title={song.notesText}>
            <span className="sd-sr">{t('notesText')}: </span>
            {song.notesText}
          </p>
        )}

        <div className="sd-hero-actions">
          <button type="button" className="btn primary big sd-cta" onClick={onCta}>
            {cta.kind === 'perform' ? <Trophy size={22} aria-hidden="true" /> : <Play size={22} fill="currentColor" aria-hidden="true" />}
            {ctaLabel}
          </button>
          <button
            type="button"
            className={`icon-btn sd-fav ${favorite ? 'on' : ''}`}
            aria-pressed={favorite}
            aria-label={favorite ? t('favRemove') : t('favAdd')}
            title={favorite ? t('favRemove') : t('favAdd')}
            onClick={onFavorite}
            disabled={favBusy}
          >
            <Heart size={22} fill={favorite ? 'currentColor' : 'none'} aria-hidden="true" />
          </button>
          <button type="button" className="btn" onClick={onEdit}>
            {builtin ? <Copy size={19} aria-hidden="true" /> : <Pencil size={19} aria-hidden="true" />}
            {builtin ? t('duplicate') : t('edit')}
          </button>
        </div>
        <p className="sd-cta-caption">{cta.caption}</p>
      </div>
    </section>
  );
}
