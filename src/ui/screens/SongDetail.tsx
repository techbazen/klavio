import { Copy } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HandsSel, Song, SongProgress } from '../../core/types';
import { buildLearningPath, nextRecommendedStep, songMastery } from '../../practice/path';
import { toast, useAppStore, type PlayConfig } from '../appStore';
import { Modal } from '../components/common';
import { repo, useProgress, useSong } from '../data';
import { useLang } from '../i18n';
import { navigate } from '../router';
import {
  cardModeKey,
  freeStepKey,
  handsLong,
  loadPrefs,
  makeEditableCopy,
  savePrefs,
  sectionLabel,
  starsOf,
  stepLoop,
  type PathStep,
  type Prefs,
} from './song/helpers';
import { Hero, type CtaKind } from './song/Hero';
import { LearningPath } from './song/LearningPath';
import { PracticePanel } from './song/PracticePanel';
import { SongDetailSkeleton, SongNotFound, BackButton } from './song/States';
import { StatsCard } from './song/StatsCard';
import { useSongStrings, type SongStrings } from './song/strings';
import './song/song.css';

/** Song detail: the "Teach me" hub for one song (learning path, practice modes, structure, stats). */
export default function SongDetail({ id }: { id: string }) {
  const t = useSongStrings();
  const song = useSong(id);
  const progress = useProgress(id);
  if (song === undefined) return <SongDetailSkeleton t={t} />;
  if (!song || song.deleted) return <SongNotFound t={t} />;
  return <SongDetailView key={song.id} song={song} progress={progress ?? undefined} t={t} />;
}

function SongDetailView({ song, progress, t }: { song: Song; progress: SongProgress | undefined; t: SongStrings }) {
  const lang = useLang();
  const reduceMotion = useAppStore((s) => s.settings.reduceMotion);
  const setPlayConfig = useAppStore((s) => s.setPlayConfig);

  // ---------------------------------------------------------------- learning path
  const built = useMemo(() => {
    try {
      return { path: buildLearningPath(song), error: false };
    } catch (e) {
      console.error('learning path failed', e);
      return { path: [] as ReturnType<typeof buildLearningPath>, error: true };
    }
  }, [song]);
  const steps: PathStep[] = built.path;

  const nextStep = useMemo<PathStep | undefined>(() => {
    if (!built.path.length) return undefined;
    try {
      return nextRecommendedStep(built.path, progress);
    } catch {
      return steps.find((s) => starsOf(progress, s.key) < 1);
    }
  }, [built.path, steps, progress]);

  const mastery = useMemo(() => {
    if (!built.path.length) return 0;
    try {
      const m = songMastery(built.path, progress);
      return isFinite(m) ? Math.max(0, Math.min(1, m)) : 0;
    } catch {
      return steps.filter((s) => starsOf(progress, s.key) >= 1).length / steps.length;
    }
  }, [built.path, steps, progress]);

  // ---------------------------------------------------------------- practice preferences
  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs(song.id));
  useEffect(() => savePrefs(song.id, prefs), [song.id, prefs]);
  const updatePrefs = (p: Partial<Prefs>) => setPrefs((prev) => ({ ...prev, ...p }));

  const [sectionId, setSectionId] = useState<string | null>(null);
  const section = song.sections.find((s) => s.id === sectionId) ?? null;

  // ---------------------------------------------------------------- favourite / edit
  const [favOverride, setFavOverride] = useState<boolean | null>(null);
  const [favBusy, setFavBusy] = useState(false);
  useEffect(() => setFavOverride(null), [song.favorite]);
  const favorite = favOverride ?? !!song.favorite;

  const [dupOpen, setDupOpen] = useState(false);
  const [dupBusy, setDupBusy] = useState(false);
  const dupBusyRef = useRef(false);
  // Stable identity: Modal re-focuses itself whenever onClose changes.
  const closeDup = useCallback(() => {
    if (!dupBusyRef.current) setDupOpen(false);
  }, []);

  const onFavorite = async () => {
    const next = !favorite;
    setFavOverride(next);
    setFavBusy(true);
    try {
      await repo.toggleFavorite(song.id);
      toast(next ? t('favAdded') : t('favRemoved'));
    } catch (e) {
      console.error('toggle favourite failed', e);
      setFavOverride(null);
      toast(t('failed'), 'err');
    } finally {
      setFavBusy(false);
    }
  };

  const onEdit = () => {
    if (song.source === 'builtin') setDupOpen(true);
    else navigate({ name: 'edit', id: song.id });
  };

  const duplicate = async () => {
    if (dupBusyRef.current) return;
    dupBusyRef.current = true;
    setDupBusy(true);
    try {
      const copy = makeEditableCopy(song, t('copySuffix'));
      await repo.saveSong(copy);
      setDupOpen(false);
      toast(t('dupDone'));
      navigate({ name: 'edit', id: copy.id });
    } catch (e) {
      console.error('duplicate failed', e);
      toast(t('failed'), 'err');
      dupBusyRef.current = false;
      setDupBusy(false);
    }
  };

  // ---------------------------------------------------------------- starting
  const launch = (config: PlayConfig) => {
    setPlayConfig(config);
    navigate({ name: 'play', id: song.id });
  };

  const startStep = (step: PathStep) => {
    launch({
      songId: song.id,
      stepKey: step.key,
      opts: {
        mode: step.mode,
        hands: step.hands,
        speed: step.speed,
        metronome: prefs.metronome,
        autoplayOtherHand: step.hands !== 'both' && prefs.autoplayOtherHand,
        loop: stepLoop(step, song),
      },
      arrangement: prefs.arrangement,
      stepTitle: lang === 'en' ? step.titleEn : step.title,
    });
  };

  const startFree = (override?: Partial<Prefs>) => {
    const p = { ...prefs, ...override };
    const mode = p.mode;
    const perform = mode === 'perform';
    const listen = mode === 'listen';
    const hands: HandsSel = perform || listen ? 'both' : p.hands;
    const speed = perform ? 1 : p.speed;
    const sec = perform ? null : section;
    const scope = sec ? sectionLabel(song, sec.id, t).title : t('whole');
    launch({
      songId: song.id,
      stepKey: freeStepKey(steps, song, mode, hands, speed, sec),
      opts: {
        mode: perform ? 'play' : mode,
        hands,
        speed,
        metronome: p.metronome,
        autoplayOtherHand: !perform && !listen && hands !== 'both' && p.autoplayOtherHand,
        loop: sec ? { startBeat: sec.startBeat, endBeat: sec.endBeat } : null,
      },
      arrangement: p.arrangement,
      stepTitle: listen ? `${scope} · ${t(cardModeKey(mode))}` : `${scope} · ${t(handsLong(hands))} · ${t(cardModeKey(mode))}`,
    });
  };

  // ---------------------------------------------------------------- hero call to action
  const hasProgress = Object.keys(progress?.best ?? {}).length > 0;
  let cta: { kind: CtaKind; caption: string; run: () => void };
  if (nextStep) {
    const title = lang === 'en' ? nextStep.titleEn : nextStep.title;
    cta = hasProgress
      ? { kind: 'continue', caption: t('ctaNext', { s: title }), run: () => startStep(nextStep) }
      : { kind: 'start', caption: t('ctaFirst', { s: title }), run: () => startStep(nextStep) };
  } else if (steps.length > 0) {
    cta = { kind: 'perform', caption: t('ctaDone'), run: () => startFree({ mode: 'perform' }) };
  } else {
    cta = { kind: 'start', caption: t('modesSub'), run: () => startFree({ mode: 'learn' }) };
  }

  return (
    <div className={`page sd-page ${reduceMotion ? 'sd-reduce' : ''}`}>
      <BackButton t={t} />

      <Hero
        song={song}
        t={t}
        mastery={mastery}
        favorite={favorite}
        favBusy={favBusy}
        cta={cta}
        onCta={cta.run}
        onFavorite={onFavorite}
        onEdit={onEdit}
      />

      <LearningPath
        song={song}
        path={steps}
        progress={progress}
        nextKey={nextStep?.key ?? null}
        mastery={mastery}
        error={built.error}
        lang={lang}
        reduceMotion={reduceMotion}
        t={t}
        onStep={startStep}
      />

      <PracticePanel
        song={song}
        path={steps}
        progress={progress}
        prefs={prefs}
        onPrefs={updatePrefs}
        section={section}
        onSection={(s) => setSectionId(s?.id ?? null)}
        onStart={() => startFree()}
        t={t}
      />

      <StatsCard progress={progress} t={t} />

      {dupOpen && (
        <Modal onClose={closeDup} labelledBy="sd-dup-title">
          <div className="sd-dialog">
            <span className="sd-dialog-icon" aria-hidden="true">
              <Copy size={28} />
            </span>
            <h2 id="sd-dup-title">{t('dupTitle')}</h2>
            <p className="muted">{t('dupBody')}</p>
            <div className="sd-dialog-actions">
              <button type="button" className="btn" onClick={closeDup} disabled={dupBusy}>
                {t('cancel')}
              </button>
              <button type="button" className="btn primary" onClick={duplicate} disabled={dupBusy}>
                <Copy size={18} aria-hidden="true" />
                {t('dupConfirm')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
