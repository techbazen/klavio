import { ArrowRight, ChevronRight, Music, Play, Plus, RotateCcw, Sparkles } from 'lucide-react';
import { Cover, ProgressRing, Stars } from '../../components/common';
import { useLang, useStrings } from '../../i18n';
import { navigate } from '../../router';
import { HandsBadge, ModeBadge, TempoBadge } from './badges';
import { MASTERED, playStep, playWholeSong, stepTitle, type SongInsight } from './library';
import './home.css';

const STR = {
  nl: {
    continue: 'Verder spelen',
    next: 'Volgende stap',
    go: 'Verder',
    details: 'Bekijk nummer',
    mastered: 'beheerst',
    masteredTitle: 'Je beheerst dit nummer!',
    masteredSub: 'Speel het nog eens helemaal door, of kies een nieuwe uitdaging.',
    playAgain: 'Speel opnieuw',
    playWhole: 'Speel het hele nummer',
    playWholeSub: 'Met beide handen, op volle snelheid.',
    unknownArtist: 'Onbekende artiest',
    welcome: 'Welkom bij Klavio',
    welcomeTitle: 'Speel je eerste nummer',
    welcomeSub: 'Begin met “{title}”: kort, makkelijk en je hoort meteen resultaat. Of voeg je eigen favoriet toe.',
    welcomeStart: 'Begin met spelen',
    welcomeAdd: 'Eigen nummer toevoegen',
    emptyTitle: 'Leer jouw favoriete nummers',
    emptySub: 'Voeg een MIDI-, MusicXML- of ABC-bestand toe, of speel zelf iets in. Klavio maakt er stap voor stap een les van.',
  },
  en: {
    continue: 'Continue playing',
    next: 'Next step',
    go: 'Continue',
    details: 'View song',
    mastered: 'mastered',
    masteredTitle: 'You’ve mastered this song!',
    masteredSub: 'Play it through once more, or pick a new challenge.',
    playAgain: 'Play again',
    playWhole: 'Play the whole song',
    playWholeSub: 'Both hands, full speed.',
    unknownArtist: 'Unknown artist',
    welcome: 'Welcome to Klavio',
    welcomeTitle: 'Play your first song',
    welcomeSub: 'Start with “{title}”: short, easy and you’ll hear results right away. Or add your own favourite.',
    welcomeStart: 'Start playing',
    welcomeAdd: 'Add your own song',
    emptyTitle: 'Learn the songs you love',
    emptySub: 'Add a MIDI, MusicXML or ABC file, or record something yourself. Klavio turns it into a step-by-step lesson.',
  },
};

/** "Verder spelen": the most recently played song with its next learning step. */
export function ContinueHero({ insight }: { insight: SongInsight }) {
  const t = useStrings(STR);
  const lang = useLang();
  const { song, next, mastery, bestStars } = insight;
  const pct = Math.round(mastery * 100);
  const done = !next && mastery >= MASTERED;
  const artist = song.artist?.trim() || t('unknownArtist');

  const start = () => {
    if (next) playStep(song.id, next, lang);
    else playWholeSong(song.id, song.title);
  };

  return (
    <section className="hm-hero" aria-labelledby="hm-hero-title">
      <div className="hm-hero-glow" aria-hidden="true" />
      <button type="button" className="hm-hero-cover" onClick={() => navigate({ name: 'song', id: song.id })} aria-label={`${t('details')}: ${song.title}`} tabIndex={-1}>
        <Cover song={song} w={560} h={380} />
      </button>
      <div className="hm-hero-body">
        <div className="hm-hero-top">
          <span className="hm-eyebrow">
            <Play size={14} strokeWidth={2.8} aria-hidden="true" />
            {t('continue')}
          </span>
          <button type="button" className="btn sm hm-hero-ghost hm-hero-details" onClick={() => navigate({ name: 'song', id: song.id })}>
            {t('details')}
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        </div>
        <h2 id="hm-hero-title" className="hm-hero-title">
          {song.title}
        </h2>
        <p className="hm-hero-artist">{artist}</p>

        {next ? (
          <div className="hm-next">
            <span className="hm-next-label">{t('next')}</span>
            <strong className="hm-next-title">{stepTitle(next, lang)}</strong>
            <span className="row wrap" style={{ gap: 6 }}>
              <ModeBadge mode={next.mode} />
              <HandsBadge hands={next.hands} />
              {next.speed < 1 && <TempoBadge speed={next.speed} />}
            </span>
          </div>
        ) : (
          <div className="hm-next">
            <strong className="hm-next-title">
              <Sparkles size={18} aria-hidden="true" style={{ color: 'var(--brass)', verticalAlign: '-3px', marginRight: 6 }} />
              {done ? t('masteredTitle') : t('playWhole')}
            </strong>
            <span className="hm-next-sub">{done ? t('masteredSub') : t('playWholeSub')}</span>
          </div>
        )}

        <div className="hm-hero-foot">
          <div className="hm-hero-mastery">
            <ProgressRing value={mastery} size={64} stroke={6} color={done ? 'var(--brass)' : 'var(--right)'}>
              {pct}
              <small>%</small>
            </ProgressRing>
            <span className="col" style={{ gap: 2 }}>
              <span className="hm-hero-mastery-label">{t('mastered')}</span>
              <Stars value={bestStars} size={18} />
            </span>
          </div>
          <div className="hm-hero-actions">
            <button type="button" className="btn primary big hm-hero-go" onClick={start}>
              {done ? <RotateCcw size={22} aria-hidden="true" /> : <Play size={22} fill="currentColor" aria-hidden="true" />}
              {done ? t('playAgain') : t('go')}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

/** First visit: invite to a built-in beginner song, or to add their own. */
export function WelcomeHero({ starter }: { starter: SongInsight | undefined }) {
  const t = useStrings(STR);
  const lang = useLang();

  const start = () => {
    if (!starter) return;
    if (starter.next) playStep(starter.song.id, starter.next, lang);
    else navigate({ name: 'song', id: starter.song.id });
  };

  return (
    <section className="hm-hero hm-hero-welcome" aria-labelledby="hm-hero-title">
      <div className="hm-hero-glow" aria-hidden="true" />
      {starter ? (
        <button type="button" className="hm-hero-cover" onClick={() => navigate({ name: 'song', id: starter.song.id })} aria-label={starter.song.title}>
          <Cover song={starter.song} w={560} h={380} />
        </button>
      ) : (
        <div className="hm-hero-cover hm-hero-art" aria-hidden="true">
          <Music size={72} strokeWidth={1.6} />
        </div>
      )}
      <div className="hm-hero-body">
        <span className="hm-eyebrow">
          <Sparkles size={14} strokeWidth={2.6} aria-hidden="true" />
          {t('welcome')}
        </span>
        <h2 id="hm-hero-title" className="hm-hero-title">
          {starter ? t('welcomeTitle') : t('emptyTitle')}
        </h2>
        <p className="hm-hero-text">{starter ? t('welcomeSub', { title: starter.song.title }) : t('emptySub')}</p>
        <div className="hm-hero-actions">
          {starter && (
            <button type="button" className="btn primary big hm-hero-go" onClick={start}>
              <Play size={22} fill="currentColor" aria-hidden="true" />
              {t('welcomeStart')}
            </button>
          )}
          <button
            type="button"
            className={starter ? 'btn ghost hm-hero-ghost' : 'btn primary big hm-hero-go'}
            onClick={() => navigate({ name: 'add' })}
          >
            {starter ? <ArrowRight size={20} aria-hidden="true" /> : <Plus size={22} aria-hidden="true" />}
            {t('welcomeAdd')}
          </button>
        </div>
      </div>
    </section>
  );
}

export function HeroSkeleton() {
  return (
    <div className="hm-hero hm-hero-skel" aria-hidden="true">
      <div className="hm-hero-cover skeleton" />
      <div className="hm-hero-body">
        <div className="skeleton" style={{ height: 14, width: 120 }} />
        <div className="skeleton" style={{ height: 34, width: '70%', marginTop: 14 }} />
        <div className="skeleton" style={{ height: 16, width: '40%', marginTop: 10 }} />
        <div className="skeleton" style={{ height: 76, width: '100%', marginTop: 22, borderRadius: 16 }} />
        <div className="skeleton" style={{ height: 60, width: 180, marginTop: 22, marginLeft: 'auto', borderRadius: 18 }} />
      </div>
    </div>
  );
}
