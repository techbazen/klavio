import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Eye,
  Hand,
  Maximize2,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Timer,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { EngineSummary, JudgementEvent, PracticeOptions } from '../../core/contracts';
import { songBars } from '../../core/tempo';
import type { HandsSel, PracticeMode, Song, StepResult } from '../../core/types';
import { simplifyArrangement } from '../../import/analyze';
import { buildLearningPath, nextRecommendedStep } from '../../practice/path';
import type { StageView } from '../../render/stage';
import { useAppStore, type PlayConfig } from '../appStore';
import { Modal, Segmented } from '../components/common';
import { repo, useSong } from '../data';
import { useStrings } from '../i18n';
import { navigate, setLeaveGuard, useRouter } from '../router';
import { getInputService } from '../services/input';
import { debugHook } from '../debugHook';
import { NEXT_KEYS, PREV_KEYS } from './settings/sections/FreePanel';
import { formatDuration } from '../components/common';
import { PlayerController, type HudState } from './player/controller';
import './player/player.css';

const STR = {
  nl: {
    back: 'Terug',
    learn: 'Leren',
    play: 'Meespelen',
    perform: 'Optreden',
    listen: 'Luisteren',
    descLearn: 'Noot voor noot: Klavio wacht tot je de juiste toets speelt.',
    descPlay: 'De noten lopen door in de maat, in jouw tempo. Je krijgt een score.',
    descListen: 'Klavio speelt het voor en de toetsen lichten op. Jij kijkt en luistert.',
    descLearnFree: 'Noot voor noot: speel de noot op je piano en tik dan op het scherm of druk op je pedaal.',
    descPlayFree: 'De noten lopen door in jouw tempo en jij speelt mee op je piano. Zonder score.',
    startHintFree: 'Tik op Start. Klavio luistert niet mee: jij bepaalt het tempo.',
    inputFree: 'Echte piano (zonder meeluisteren)',
    freeNext: 'Volgende',
    freePrev: 'Vorige',
    freeTip: 'Gespeeld? Tik op het scherm of druk op je pedaal',
    guideOn: 'Klavio speelt zacht mee',
    guideOff: 'Klavio speelt niet mee',
    freeDone: 'Goed geoefend!',
    freeTime: 'Oefentijd: {t}',
    listenDone: 'Mooi geluisterd!',
    listenBody: 'Nu zelf proberen? Bij Leren wacht Klavio bij elke noot tot je hem speelt.',
    listenLearn: 'Nu zelf leren',
    listenAgain: 'Nog eens luisteren',
    freeNoStars: 'Zonder meeluisteren geeft Klavio geen sterren. Wil je sterren verdienen? Kies bij Instellingen → Piano verbinden een digitale piano of de microfoon.',
    left: 'Links',
    right: 'Rechts',
    both: 'Beide',
    tapToStart: 'Klaar om te spelen?',
    startHint: 'Tik op Start of speel de eerste noot.',
    start: 'Start',
    loading: 'Vleugel laden… {p}%',
    paused: 'Gepauzeerd',
    resume: 'Verder spelen',
    restart: 'Opnieuw beginnen',
    exit: 'Stoppen',
    tempo: 'Tempo',
    hands: 'Handen',
    mode: 'Modus',
    view: 'Weergave',
    viewFall: 'Vallende noten',
    viewStaff: 'Notenbalk',
    viewSplit: 'Beide',
    metronome: 'Metronoom',
    loop: 'Herhalen',
    loopClear: 'Herhaling uit',
    combo: 'combo',
    resultsTitle: 'Goed gedaan!',
    resultsTitleLow: 'Blijf oefenen!',
    resultsTitleTop: 'Fantastisch!',
    accuracy: 'Nauwkeurigheid',
    perfect: 'Perfect',
    good: 'Goed',
    missed: 'Gemist',
    wrong: 'Fout',
    maxCombo: 'Langste reeks',
    timing: 'Timing',
    early: 'Te vroeg',
    onTime: 'Op tijd',
    late: 'Te laat',
    bars: 'Per maat — tik op een rode maat om die te oefenen',
    again: 'Opnieuw',
    next: 'Volgende stap',
    toSong: 'Naar het nummer',
    coach: 'Dit stuk is nog lastig. Langzamer oefenen in de leermodus?',
    coachYes: 'Ja, langzamer',
    notFound: 'Dit nummer bestaat niet (meer).',
    input: 'Invoer',
    inputMidi: 'MIDI: {name}',
    inputMic: 'Microfoon',
    inputTouch: 'Schermtoetsenbord',
    waiting: 'Speel de oplichtende toetsen',
    fullscreen: 'Volledig scherm',
    score: 'Score',
    noTiming: 'In de leermodus telt alleen of je de goede toetsen speelt.',
  },
  en: {
    back: 'Back',
    learn: 'Learn',
    play: 'Play along',
    perform: 'Perform',
    listen: 'Listen',
    descLearn: 'Note by note: Klavio waits until you play the right key.',
    descPlay: 'The notes keep moving in time, at your tempo. You get a score.',
    descListen: 'Klavio plays it for you and the keys light up. You watch and listen.',
    descLearnFree: 'Note by note: play the note on your piano, then tap the screen or press your pedal.',
    descPlayFree: 'The notes keep moving at your tempo and you play along on your piano. No score.',
    startHintFree: 'Tap Start. Klavio does not listen: you set the pace.',
    inputFree: 'Real piano (without listening)',
    freeNext: 'Next',
    freePrev: 'Previous',
    freeTip: 'Played it? Tap the screen or press your pedal',
    guideOn: 'Klavio plays softly along',
    guideOff: 'Klavio stays silent',
    freeDone: 'Well practised!',
    freeTime: 'Practice time: {t}',
    listenDone: 'Nicely listened!',
    listenBody: 'Try it yourself? In Learn, Klavio waits at every note until you play it.',
    listenLearn: 'Learn it now',
    listenAgain: 'Listen again',
    freeNoStars: 'Without listening Klavio gives no stars. Want to earn stars? Pick a digital piano or the microphone in Settings → Connect piano.',
    left: 'Left',
    right: 'Right',
    both: 'Both',
    tapToStart: 'Ready to play?',
    startHint: 'Tap Start or play the first note.',
    start: 'Start',
    loading: 'Loading piano… {p}%',
    paused: 'Paused',
    resume: 'Resume',
    restart: 'Restart',
    exit: 'Stop',
    tempo: 'Tempo',
    hands: 'Hands',
    mode: 'Mode',
    view: 'View',
    viewFall: 'Falling notes',
    viewStaff: 'Sheet music',
    viewSplit: 'Both',
    metronome: 'Metronome',
    loop: 'Loop',
    loopClear: 'Loop off',
    combo: 'combo',
    resultsTitle: 'Well done!',
    resultsTitleLow: 'Keep practising!',
    resultsTitleTop: 'Fantastic!',
    accuracy: 'Accuracy',
    perfect: 'Perfect',
    good: 'Good',
    missed: 'Missed',
    wrong: 'Wrong',
    maxCombo: 'Best streak',
    timing: 'Timing',
    early: 'Early',
    onTime: 'On time',
    late: 'Late',
    bars: 'Per bar — tap a red bar to practise it',
    again: 'Again',
    next: 'Next step',
    toSong: 'Song page',
    coach: 'This part is still tricky. Practise slower in learn mode?',
    coachYes: 'Yes, slower',
    notFound: 'This song no longer exists.',
    input: 'Input',
    inputMidi: 'MIDI: {name}',
    inputMic: 'Microphone',
    inputTouch: 'On-screen keyboard',
    waiting: 'Play the glowing keys',
    fullscreen: 'Fullscreen',
    score: 'Score',
    noTiming: 'In learn mode only the right keys count, not timing.',
  },
};

type T = ReturnType<typeof useStrings<typeof STR.nl>>;

// Diagnostics / e2e tests: the learning path exactly as the player builds it.
debugHook.path = { buildLearningPath, nextRecommendedStep };

function defaultConfig(id: string): PlayConfig {
  return { songId: id, stepKey: null, opts: { mode: 'learn', hands: 'both', speed: 1 }, arrangement: 'full' };
}

export default function Player({ id }: { id: string }) {
  const t = useStrings(STR);
  const song = useSong(id);
  const stored = useAppStore((s) => s.playConfig);
  const [config, setConfig] = useState<PlayConfig>(() => (stored && stored.songId === id ? stored : defaultConfig(id)));
  const [runKey, setRunKey] = useState(0);
  // A new play config from elsewhere (e.g. a workout card) while this screen is open starts a fresh run.
  useEffect(() => {
    if (stored && stored.songId === id && stored !== config) {
      setConfig(stored);
      setRunKey((k) => k + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored, id]);

  const arranged = useMemo(() => (song ? (config.arrangement === 'full' ? song : simplifyArrangement(song, config.arrangement)) : null), [song, config.arrangement]);

  if (song === undefined) return <div className="player-shell" />;
  if (!song || !arranged)
    return (
      <div className="player-shell center">
        <p>{t('notFound')}</p>
        <button className="btn" onClick={() => navigate({ name: 'home' })}>
          {t('back')}
        </button>
      </div>
    );
  return (
    <PlayerRun
      key={`${runKey}:${song.id}:${config.arrangement}`}
      song={song}
      arranged={arranged}
      config={config}
      t={t}
      onConfig={(c) => {
        useAppStore.getState().setPlayConfig(c);
        setConfig(c);
        setRunKey((k) => k + 1);
      }}
    />
  );
}

function PlayerRun({ song, arranged, config, t, onConfig }: { song: Song; arranged: Song; config: PlayConfig; t: T; onConfig: (c: PlayConfig) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ctrlRef = useRef<PlayerController | null>(null);
  const judgements = useRef<JudgementEvent[]>([]);
  const settings = useAppStore((s) => s.settings);
  const [hud, setHud] = useState<HudState | null>(null);
  const [summary, setSummary] = useState<EngineSummary | null>(null);
  const [paused, setPaused] = useState(false);
  const [view, setView] = useState<StageView>(settings.defaultView);
  const [tempoOpen, setTempoOpen] = useState(false);
  const [inputLabel, setInputLabel] = useState('');
  const loggedRef = useRef(false);
  // practising on a real piano that Klavio does not listen to (fixed for this run)
  const [free] = useState(() => settings.inputMode === 'free');
  const [practisedSec, setPractisedSec] = useState(0);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const ctrl = new PlayerController({
      canvas: cv,
      song: arranged,
      // A learning-path step over a section is played once and scored; a hand-made loop repeats.
      opts: { ...config.opts, loopPasses: config.opts.loopPasses ?? (config.stepKey && config.opts.loop ? 1 : 0) },
      settings,
      view,
      onHud: setHud,
      onFinished: (s) => {
        setPractisedSec(ctrlRef.current?.practiceSec ?? 0);
        setSummary(s);
        void persistResult(s);
      },
      onJudgement: (j) => judgements.current.push(j),
    });
    ctrlRef.current = ctrl;
    debugHook.player = ctrl;
    const svc = getInputService();
    void svc.ensureStarted(settings);
    const offStatus = svc.onStatus((s) =>
      setInputLabel(free ? t('inputFree') : s.midiName ? t('inputMidi', { name: s.midiName }) : s.mic ? t('inputMic') : t('inputTouch')),
    );
    const onVis = () => document.hidden && ctrl.pause();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      offStatus();
      void logPartial(ctrl);
      ctrl.destroy();
      ctrlRef.current = null;
      if (debugHook.player === ctrl) delete debugHook.player;
      getInputService().stopMic();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    ctrlRef.current?.applySettings(settings);
  }, [settings]);

  // Android back gesture while playing: pause and show the menu instead of leaving.
  useEffect(() => {
    setLeaveGuard(() => {
      const c = ctrlRef.current;
      const st = c?.engine.status;
      if (c && (st === 'playing' || st === 'waiting' || st === 'countin')) {
        c.pause();
        setPaused(true);
        return false;
      }
      return true;
    });
    return () => setLeaveGuard(null);
  }, []);

  // Pause on Android back gesture / escape is handled by router; space toggles pause on keyboards.
  // Free mode, learn: page-turner pedals (they act as a keyboard) and Space / arrows move on or back.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const onControl = !!el && /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(el.tagName);
      const c = ctrlRef.current;
      if (free && c && hud?.opts.mode === 'learn' && !summary && !paused) {
        const st = hud.status;
        if (NEXT_KEYS.has(e.code) && (st === 'waiting' || st === 'playing' || st === 'ready') && !(onControl && (e.code === 'Space' || e.code.endsWith('Enter')))) {
          e.preventDefault();
          if (!e.repeat) c.advance();
          return;
        }
        if (PREV_KEYS.has(e.code) && (st === 'waiting' || st === 'playing') && !onControl) {
          e.preventDefault();
          if (!e.repeat) c.back();
          return;
        }
      }
      if (e.code === 'Space' && !(onControl && el?.tagName === 'BUTTON')) {
        e.preventDefault();
        togglePause();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const stepKey = config.stepKey ?? `custom:${config.opts.hands ?? 'both'}:${config.opts.mode ?? 'learn'}`;

  async function persistResult(s: EngineSummary) {
    const ctrl = ctrlRef.current;
    if (!ctrl || loggedRef.current) return;
    loggedRef.current = true;
    const result: StepResult = { stars: s.stars, accuracy: s.accuracy, score: s.score, at: Date.now() };
    // without listening there is nothing to score: only the practice time counts
    const judged = !free;
    try {
      if (judged && (config.opts.mode ?? 'learn') !== 'listen') await repo.recordStepResult(song.id, stepKey, result);
      await repo.addPracticeTime(song.id, ctrl.practiceSec);
      await repo.logSession({
        id: `${song.id}-${ctrl.startedAt}`,
        songId: song.id,
        startedAt: ctrl.startedAt,
        durationSec: ctrl.practiceSec,
        mode: (config.opts.mode ?? 'learn') as PracticeMode,
        hands: (config.opts.hands ?? 'both') as HandsSel,
        speed: config.opts.speed ?? 1,
        accuracy: judged ? s.accuracy : 0,
        notesHit: judged ? s.notesHit : 0,
        notesTotal: judged ? s.notesTotal : 0,
        updatedAt: Date.now(),
      });
    } catch (e) {
      console.error('saving result failed', e);
    }
  }

  async function logPartial(ctrl: PlayerController) {
    if (loggedRef.current || ctrl.practiceSec < 5) return;
    loggedRef.current = true;
    try {
      await repo.addPracticeTime(song.id, ctrl.practiceSec);
      const sum = ctrl.engine.summary();
      await repo.logSession({
        id: `${song.id}-${ctrl.startedAt}`,
        songId: song.id,
        startedAt: ctrl.startedAt,
        durationSec: ctrl.practiceSec,
        mode: (config.opts.mode ?? 'learn') as PracticeMode,
        hands: (config.opts.hands ?? 'both') as HandsSel,
        speed: config.opts.speed ?? 1,
        accuracy: free ? 0 : sum.accuracy,
        notesHit: free ? 0 : sum.notesHit,
        notesTotal: free ? 0 : sum.notesTotal,
        updatedAt: Date.now(),
      });
    } catch (e) {
      console.error('saving practice time failed', e);
    }
  }

  function togglePause() {
    const c = ctrlRef.current;
    if (!c || !hud) return;
    if (hud.status === 'paused') {
      setPaused(false);
      c.resume();
    } else if (hud.status === 'playing' || hud.status === 'waiting' || hud.status === 'countin') {
      c.pause();
      setPaused(true);
    }
  }

  function setOpt(p: Partial<PracticeOptions>) {
    ctrlRef.current?.setOptions(p);
  }

  const opts = hud?.opts;
  const status = hud?.status ?? 'ready';
  const ready = status === 'ready';
  const progress = hud ? Math.max(0, Math.min(1, hud.beat / Math.max(1, arranged.lengthBeats))) : 0;

  return (
    <div className="player-shell">
      <canvas ref={canvasRef} className="stage-canvas" aria-label="Pianorol en toetsenbord" />

      <header className="hud">
        <button className="icon-btn dark" aria-label={t('back')} onClick={() => useRouter.getState().back({ name: 'song', id: song.id })}>
          <ArrowLeft size={22} />
        </button>
        <div className="hud-title">
          <strong>{song.title}</strong>
          <span>{config.stepTitle ?? `${t(opts?.mode === 'play' ? (opts.speed >= 1 && !opts.autoplayOtherHand ? 'perform' : 'play') : opts?.mode === 'listen' ? 'listen' : 'learn')} · ${t(opts?.hands === 'L' ? 'left' : opts?.hands === 'R' ? 'right' : 'both')}`}</span>
        </div>
        <Timeline song={arranged} beat={hud?.beat ?? 0} progress={progress} loop={hud?.loop ?? null} onLoop={(l) => setOpt({ loop: l })} onSeek={(b) => ctrlRef.current?.seek(b)} t={t} />
        <div className="hud-actions">
          <Segmented
            dark
            value={(opts?.hands ?? 'both') as HandsSel}
            onChange={(h) => setOpt({ hands: h })}
            options={[
              { value: 'L', label: <span className="hand-dot l">L</span> },
              { value: 'both', label: <Hand size={18} aria-label={t('both')} /> },
              { value: 'R', label: <span className="hand-dot r">R</span> },
            ]}
          />
          {free && opts?.mode === 'play' && (
            <button
              className={`icon-btn dark ${hud?.guideSound ? 'on' : ''}`}
              aria-label={hud?.guideSound ? t('guideOn') : t('guideOff')}
              aria-pressed={!!hud?.guideSound}
              title={hud?.guideSound ? t('guideOn') : t('guideOff')}
              onClick={() => ctrlRef.current?.setGuideSound(!hud?.guideSound)}
            >
              {hud?.guideSound ? <Volume2 size={20} /> : <VolumeX size={20} />}
            </button>
          )}
          <button className={`icon-btn dark ${tempoOpen ? 'on' : ''}`} aria-label={t('tempo')} onClick={() => setTempoOpen((v) => !v)}>
            <Timer size={20} />
            <span className="tiny num">{Math.round((opts?.speed ?? 1) * 100)}%</span>
          </button>
          <button className="icon-btn dark" aria-label={t('view')} onClick={() => {
            const next: StageView = view === 'waterfall' ? 'split' : view === 'split' ? 'staff' : 'waterfall';
            setView(next);
            ctrlRef.current?.setView(next);
          }}>
            <Eye size={20} />
          </button>
          <button className="icon-btn dark pause-btn" aria-label={t('paused')} onClick={togglePause}>
            {status === 'paused' ? <Play size={22} /> : <Pause size={22} />}
          </button>
        </div>
      </header>

      {tempoOpen && opts && (
        <div className="tempo-pop">
          <div className="row between">
            <strong>{t('tempo')}</strong>
            <span className="num big-num">{Math.round(opts.speed * 100)}%</span>
          </div>
          <input type="range" min={25} max={150} step={5} value={Math.round(opts.speed * 100)} onChange={(e) => setOpt({ speed: Number(e.target.value) / 100 })} aria-label={t('tempo')} />
          <div className="row">
            {[50, 75, 100].map((p) => (
              <button key={p} className="chip dark-chip" aria-pressed={Math.round(opts.speed * 100) === p} onClick={() => setOpt({ speed: p / 100 })}>
                {p}%
              </button>
            ))}
            <button className="chip dark-chip" aria-pressed={opts.metronome} onClick={() => setOpt({ metronome: !opts.metronome })}>
              {t('metronome')}
            </button>
          </div>
        </div>
      )}

      {hud && !free && hud.combo >= 5 && (status === 'playing' || status === 'waiting') && (
        <div className="combo" key={Math.floor(hud.combo / 10)}>
          <span className="num">{hud.combo}</span>
          <small>{t('combo')}</small>
        </div>
      )}

      {hud && status === 'waiting' && hud.waitingSec > 2.5 && !free && (
        <div className="wait-tip">{t('waiting')}</div>
      )}

      {free && opts?.mode === 'learn' && (status === 'waiting' || status === 'playing') && !summary && (
        <div className="free-nav">
          {hud && status === 'waiting' && hud.waitingSec > 3 && <div className="free-tip">{t('freeTip')}</div>}
          <button className="free-btn prev" onClick={(e) => { e.currentTarget.blur(); ctrlRef.current?.back(); }} aria-label={t('freePrev')}>
            <ChevronLeft size={26} />
          </button>
          <button className="free-btn next" onClick={(e) => { e.currentTarget.blur(); ctrlRef.current?.advance(); }}>
            {t('freeNext')} <ChevronRight size={26} />
          </button>
        </div>
      )}

      {ready && !summary && (
        <div className="start-overlay">
          <div className="start-card">
            <h2>{t('tapToStart')}</h2>
            <p className="muted-dark">{free ? t('startHintFree') : t('startHint')}</p>
            <div className="row wrap" style={{ justifyContent: 'center' }}>
              <Segmented
                dark
                value={(opts?.mode ?? 'learn') as PracticeMode}
                onChange={(m) => setOpt({ mode: m })}
                options={[
                  { value: 'learn', label: t('learn') },
                  { value: 'play', label: t('play') },
                  { value: 'listen', label: t('listen') },
                ]}
              />
            </div>
            <p className="mode-desc" aria-live="polite">
              {modeDesc(opts?.mode ?? 'learn', free, t)}
            </p>
            <button className="btn primary big" disabled={!hud?.audioReady} onClick={() => ctrlRef.current?.start()}>
              <Play size={22} /> {hud?.audioReady ? t('start') : t('loading', { p: 0 })}
            </button>
            <p className="input-label">
              {t('input')}: {inputLabel || t('inputTouch')}
            </p>
            <button className="btn ghost sm fs-btn" onClick={() => document.documentElement.requestFullscreen?.().catch(() => undefined)}>
              <Maximize2 size={16} /> {t('fullscreen')}
            </button>
          </div>
        </div>
      )}

      {paused && status === 'paused' && opts && (
        <Modal dark onClose={togglePause} labelledBy="pause-title">
          <div className="pause-sheet">
            <h2 id="pause-title">{t('paused')}</h2>
            <div className="pause-grid">
              <div className="field">
                <label>{t('mode')}</label>
                <Segmented
                  dark
                  value={opts.mode}
                  onChange={(m) => setOpt({ mode: m })}
                  options={[
                    { value: 'learn', label: t('learn') },
                    { value: 'play', label: t('play') },
                    { value: 'listen', label: t('listen') },
                  ]}
                />
                <p className="mode-desc small">{modeDesc(opts.mode, free, t)}</p>
              </div>
              <div className="field">
                <label>{t('hands')}</label>
                <Segmented
                  dark
                  value={opts.hands}
                  onChange={(h) => setOpt({ hands: h })}
                  options={[
                    { value: 'L', label: t('left') },
                    { value: 'both', label: t('both') },
                    { value: 'R', label: t('right') },
                  ]}
                />
              </div>
              <div className="field">
                <label>
                  {t('tempo')} · <span className="num">{Math.round(opts.speed * 100)}%</span>
                </label>
                <input type="range" min={25} max={150} step={5} value={Math.round(opts.speed * 100)} onChange={(e) => setOpt({ speed: Number(e.target.value) / 100 })} />
              </div>
              <div className="field">
                <label>{t('view')}</label>
                <Segmented
                  dark
                  value={view}
                  onChange={(v) => {
                    setView(v);
                    ctrlRef.current?.setView(v);
                  }}
                  options={[
                    { value: 'waterfall', label: t('viewFall') },
                    { value: 'split', label: t('viewSplit') },
                    { value: 'staff', label: t('viewStaff') },
                  ]}
                />
              </div>
            </div>
            <div className="row wrap pause-actions">
              <button className="btn primary big" onClick={togglePause}>
                <Play size={20} /> {t('resume')}
              </button>
              <button className="btn big dark-outline" onClick={() => { setPaused(false); ctrlRef.current?.restart(); }}>
                <RotateCcw size={20} /> {t('restart')}
              </button>
              <button className="btn big dark-outline" onClick={() => navigate({ name: 'song', id: song.id }, { replace: true })}>
                <X size={20} /> {t('exit')}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {summary && config.opts.mode === 'listen' && (
        <ListenResults
          t={t}
          onLearn={() => onConfig({ ...config, stepKey: null, stepTitle: undefined, opts: { ...config.opts, mode: 'learn' } })}
          onAgain={() => onConfig({ ...config })}
          onSong={() => navigate({ name: 'song', id: song.id }, { replace: true })}
        />
      )}

      {summary && free && config.opts.mode !== 'listen' && (
        <FreeResults
          seconds={practisedSec}
          t={t}
          onAgain={() => onConfig({ ...config })}
          onSong={() => navigate({ name: 'song', id: song.id }, { replace: true })}
          onNext={() => {
            // nothing is scored, so simply the next step of the learning path
            const path = buildLearningPath(song);
            const i = config.stepKey ? path.findIndex((s) => s.key === config.stepKey) : -1;
            const step = i >= 0 ? path[i + 1] : undefined;
            if (!step) return navigate({ name: 'song', id: song.id }, { replace: true });
            onConfig({
              songId: song.id,
              stepKey: step.key,
              stepTitle: useAppStore.getState().settings.language === 'en' ? step.titleEn : step.title,
              arrangement: config.arrangement,
              opts: { ...config.opts, mode: step.mode, hands: step.hands, speed: step.speed, loop: step.sectionId ? step.range : null },
            });
          }}
        />
      )}

      {summary && !free && config.opts.mode !== 'listen' && (
        <Results
          song={arranged}
          summary={summary}
          judgements={judgements.current}
          mode={config.opts.mode ?? 'learn'}
          hands={(config.opts.hands ?? 'both') as HandsSel}
          t={t}
          onAgain={() => onConfig({ ...config })}
          onLoopBars={(startBeat, endBeat) =>
            onConfig({ ...config, opts: { ...config.opts, mode: 'learn', speed: Math.max(0.5, (config.opts.speed ?? 1) * 0.8), loop: { startBeat, endBeat } }, stepKey: null, stepTitle: undefined })
          }
          onNext={async () => {
            const progress = await repo.getProgress(song.id);
            const path = buildLearningPath(song);
            const step = nextRecommendedStep(path, progress ?? undefined);
            if (!step) return navigate({ name: 'song', id: song.id }, { replace: true });
            onConfig({
              songId: song.id,
              stepKey: step.key,
              stepTitle: useAppStore.getState().settings.language === 'en' ? step.titleEn : step.title,
              arrangement: config.arrangement,
              opts: { mode: step.mode, hands: step.hands, speed: step.speed, loop: step.sectionId ? step.range : null },
            });
          }}
          onSong={() => navigate({ name: 'song', id: song.id }, { replace: true })}
          onSlower={() => onConfig({ ...config, opts: { ...config.opts, mode: 'learn', speed: Math.max(0.4, (config.opts.speed ?? 1) - 0.2) } })}
        />
      )}
    </div>
  );
}

function Timeline({ song, beat, progress, loop, onLoop, onSeek, t }: { song: Song; beat: number; progress: number; loop: { startBeat: number; endBeat: number } | null; onLoop: (l: { startBeat: number; endBeat: number } | null) => void; onSeek: (b: number) => void; t: T }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ startBeat: number; moved: boolean } | null>(null);
  const bars = useMemo(() => songBars(song), [song]);
  const L = Math.max(1, song.lengthBeats);
  const beatAt = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.max(0, Math.min(L, ((clientX - r.left) / r.width) * L));
  };
  const snapBar = (b: number, up: boolean) => {
    for (const bar of bars) if (b >= bar.startBeat - 1e-6 && b < bar.endBeat) return up ? bar.endBeat : bar.startBeat;
    return up ? L : 0;
  };
  return (
    <div className="timeline-wrap">
      <div
        ref={ref}
        className="timeline"
        role="slider"
        aria-label="Positie"
        aria-valuemin={0}
        aria-valuemax={Math.round(L)}
        aria-valuenow={Math.round(beat)}
        onPointerDown={(e) => {
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          drag.current = { startBeat: beatAt(e.clientX), moved: false };
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          const b = beatAt(e.clientX);
          if (Math.abs(b - drag.current.startBeat) > L * 0.02) {
            drag.current.moved = true;
            const a = Math.min(b, drag.current.startBeat);
            const z = Math.max(b, drag.current.startBeat);
            onLoop({ startBeat: snapBar(a, false), endBeat: snapBar(z, true) });
          }
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          if (!d || d.moved) return;
          const b = beatAt(e.clientX);
          const sec = song.sections.find((s) => b >= s.startBeat && b < s.endBeat);
          if (sec && !(loop && loop.startBeat === sec.startBeat && loop.endBeat === sec.endBeat)) onLoop({ startBeat: sec.startBeat, endBeat: sec.endBeat });
          else onSeek(snapBar(b, false));
        }}
      >
        {song.sections.map((s, i) => (
          <span key={s.id} className={`tl-sec ${i % 2 ? 'odd' : ''}`} style={{ left: `${(s.startBeat / L) * 100}%`, width: `${((s.endBeat - s.startBeat) / L) * 100}%` }} />
        ))}
        {loop && <span className="tl-loop" style={{ left: `${(loop.startBeat / L) * 100}%`, width: `${((loop.endBeat - loop.startBeat) / L) * 100}%` }} />}
        <span className="tl-fill" style={{ width: `${progress * 100}%` }} />
        <span className="tl-head" style={{ left: `${progress * 100}%` }} />
      </div>
      {loop && (
        <button className="loop-chip" onClick={() => onLoop(null)} aria-label={t('loopClear')}>
          <Repeat size={14} /> <X size={14} />
        </button>
      )}
    </div>
  );
}

function Results({ song, summary, judgements, mode, hands, t, onAgain, onNext, onSong, onLoopBars, onSlower }: {
  song: Song;
  summary: EngineSummary;
  judgements: JudgementEvent[];
  mode: PracticeMode;
  hands: HandsSel;
  t: T;
  onAgain: () => void;
  onNext: () => void;
  onSong: () => void;
  onLoopBars: (a: number, b: number) => void;
  onSlower: () => void;
}) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    let i = 0;
    const id = setInterval(() => {
      i++;
      setShown(i);
      if (i >= 3) clearInterval(id);
    }, 380);
    return () => clearInterval(id);
  }, []);
  const acc = Math.round(summary.accuracy * 100);
  const title = summary.stars >= 3 ? t('resultsTitleTop') : summary.stars >= 1 ? t('resultsTitle') : t('resultsTitleLow');
  // timing distribution
  const offs = summary.offsets ?? [];
  const early = offs.filter((o) => o < -60).length;
  const late = offs.filter((o) => o > 60).length;
  const ontime = offs.length - early - late;
  // per-bar accuracy from judgements of the user's notes
  const bars = useMemo(() => songBars(song), [song]);
  const perBar = useMemo(() => {
    const userNote = (h: 'L' | 'R') => hands === 'both' || hands === h;
    const totals = bars.map(() => ({ hit: 0, total: 0 }));
    const byId = new Map<number, string>();
    for (const j of judgements) if (j.noteId != null) byId.set(j.noteId, j.judgement);
    let bi = 0;
    for (const n of song.notes) {
      if (!userNote(n.hand)) continue;
      while (bi + 1 < bars.length && bars[bi + 1].startBeat <= n.start + 1e-6) bi++;
      const j = byId.get(n.id);
      if (!j) continue;
      totals[bi].total++;
      if (j !== 'miss') totals[bi].hit++;
    }
    return totals;
  }, [bars, judgements, song, hands]);
  const firstBar = perBar.findIndex((b) => b.total > 0);
  const lastBar = perBar.length - 1 - [...perBar].reverse().findIndex((b) => b.total > 0);
  return (
    <Modal dark labelledBy="res-title">
      <div className="results">
        <div className="res-stars" aria-label={`${summary.stars} sterren`}>
          {[0, 1, 2].map((i) => (
            <span key={i} className={`res-star ${i < Math.min(shown, summary.stars) ? 'on' : ''} s${i}`}>
              <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">
                <path d="M12 2.6l2.83 5.9 6.47.79-4.77 4.47 1.22 6.42L12 17.02 6.25 20.18l1.22-6.42L2.7 9.29l6.47-.79z" />
              </svg>
            </span>
          ))}
        </div>
        <h2 id="res-title">{title}</h2>
        <div className="res-body">
          <div className="res-donut">
            <Donut value={summary.accuracy} />
            <div className="res-donut-label">
              <span className="num">{acc}%</span>
              <small>{t('accuracy')}</small>
            </div>
          </div>
          <div className="res-stats">
            <Stat label={mode === 'learn' ? t('good') : t('perfect')} value={mode === 'learn' ? summary.notesHit : summary.perfect} color="var(--right)" />
            {mode !== 'learn' && <Stat label={t('good')} value={summary.good} color="#9be7bd" />}
            <Stat label={t('missed')} value={summary.missed} color="#9a93a6" />
            <Stat label={t('wrong')} value={summary.wrong} color="var(--danger)" />
            <Stat label={t('maxCombo')} value={summary.maxCombo} color="var(--brass)" />
            <Stat label={t('score')} value={summary.score} color="#fff" />
          </div>
        </div>
        {mode === 'play' && offs.length > 0 ? (
          <div className="res-timing">
            <span className="small">{t('timing')}</span>
            <div className="timing-bar">
              <span style={{ flex: early || 0.001, background: '#f5a524' }} title={t('early')} />
              <span style={{ flex: ontime || 0.001, background: 'var(--right)' }} title={t('onTime')} />
              <span style={{ flex: late || 0.001, background: '#a78bfa' }} title={t('late')} />
            </div>
            <div className="row between small muted-dark">
              <span>{t('early')} {early}</span>
              <span>{t('onTime')} {ontime}</span>
              <span>{t('late')} {late}</span>
            </div>
          </div>
        ) : (
          mode === 'learn' && <p className="small muted-dark">{t('noTiming')}</p>
        )}
        {perBar.some((b) => b.total > 0) && (
          <div className="res-bars">
            <span className="small muted-dark">{t('bars')}</span>
            <div className="bar-heat">
              {perBar.map((b, i) => {
                // only the bars of the part that was practised
                if (i < firstBar || i > lastBar) return null;
                const a = b.total ? b.hit / b.total : null;
                const color = a == null ? 'rgba(255,255,255,0.08)' : a >= 0.9 ? 'var(--right)' : a >= 0.6 ? '#f5c451' : 'var(--danger)';
                return (
                  <button
                    key={i}
                    className="heat-cell"
                    style={{ background: color }}
                    aria-label={`Maat ${i + 1}${a == null ? '' : `: ${Math.round(a * 100)}%`}`}
                    disabled={a == null}
                    onClick={() => onLoopBars(bars[i].startBeat, bars[Math.min(bars.length - 1, i + 1)].endBeat)}
                  />
                );
              })}
            </div>
          </div>
        )}
        {summary.accuracy < 0.6 && mode !== 'learn' && (
          <div className="coach">
            <span>{t('coach')}</span>
            <button className="btn sm" onClick={onSlower}>
              {t('coachYes')}
            </button>
          </div>
        )}
        <div className="row wrap res-actions">
          <button className="btn big dark-outline" onClick={onAgain}>
            <RotateCcw size={20} /> {t('again')}
          </button>
          <button className="btn big dark-outline" onClick={onSong}>
            {t('toSong')}
          </button>
          <button className="btn primary big" onClick={onNext}>
            {t('next')} <Play size={20} />
          </button>
        </div>
      </div>
    </Modal>
  );
}

function modeDesc(mode: PracticeMode, free: boolean, t: T): string {
  if (mode === 'listen') return t('descListen');
  if (mode === 'play') return free ? t('descPlayFree') : t('descPlay');
  return free ? t('descLearnFree') : t('descLearn');
}

/** End of "Luisteren": nothing was played by the user, so no score; invite them to learn it. */
function ListenResults({ t, onLearn, onAgain, onSong }: { t: T; onLearn: () => void; onAgain: () => void; onSong: () => void }) {
  return (
    <Modal dark labelledBy="res-title">
      <div className="results free-results listen-end">
        <div className="free-badge" aria-hidden="true">
          <svg viewBox="0 0 64 64" width="72" height="72">
            <circle cx="32" cy="32" r="30" fill="rgba(227,168,33,0.16)" />
            <path d="M18 36v-4a14 14 0 0 1 28 0v4" fill="none" stroke="#E3A821" strokeWidth="4" strokeLinecap="round" />
            <rect x="14" y="34" width="9" height="13" rx="3" fill="#E3A821" />
            <rect x="41" y="34" width="9" height="13" rx="3" fill="#E3A821" />
          </svg>
        </div>
        <h2 id="res-title">{t('listenDone')}</h2>
        <p className="small muted-dark free-note">{t('listenBody')}</p>
        <div className="row wrap res-actions">
          <button className="btn big dark-outline" onClick={onAgain}>
            <RotateCcw size={20} /> {t('listenAgain')}
          </button>
          <button className="btn big dark-outline" onClick={onSong}>
            {t('toSong')}
          </button>
          <button className="btn primary big" onClick={onLearn}>
            {t('listenLearn')} <Play size={20} />
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** End of a run without listening: no stars or accuracy, just the practice time. */
function FreeResults({ seconds, t, onAgain, onNext, onSong }: { seconds: number; t: T; onAgain: () => void; onNext: () => void; onSong: () => void }) {
  return (
    <Modal dark labelledBy="res-title">
      <div className="results free-results">
        <div className="free-badge" aria-hidden="true">
          <svg viewBox="0 0 64 64" width="72" height="72">
            <circle cx="32" cy="32" r="30" fill="rgba(46,212,122,0.16)" />
            <path d="M20 33l8 8 17-18" fill="none" stroke="#2ED47A" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <h2 id="res-title">{t('freeDone')}</h2>
        <p className="free-time">{t('freeTime', { t: formatDuration(seconds) })}</p>
        <p className="small muted-dark free-note">{t('freeNoStars')}</p>
        <div className="row wrap res-actions">
          <button className="btn big dark-outline" onClick={onAgain}>
            <RotateCcw size={20} /> {t('again')}
          </button>
          <button className="btn big dark-outline" onClick={onSong}>
            {t('toSong')}
          </button>
          <button className="btn primary big" onClick={onNext}>
            {t('next')} <Play size={20} />
          </button>
        </div>
      </div>
    </Modal>
  );
}

function Stat({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="stat">
      <span className="stat-dot" style={{ background: color }} />
      <span className="stat-label">{label}</span>
      <span className="stat-value num">{value}</span>
    </div>
  );
}

function Donut({ value }: { value: number }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  const [v, setV] = useState(0);
  useEffect(() => {
    const id = requestAnimationFrame(() => setV(value));
    return () => cancelAnimationFrame(id);
  }, [value]);
  return (
    <svg width="132" height="132" viewBox="0 0 132 132" aria-hidden="true">
      <circle cx="66" cy="66" r={r} fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth="12" />
      <circle cx="66" cy="66" r={r} fill="none" stroke="url(#dg)" strokeWidth="12" strokeLinecap="round" strokeDasharray={`${c * v} ${c}`} transform="rotate(-90 66 66)" style={{ transition: 'stroke-dasharray 1s cubic-bezier(.2,.8,.2,1)' }} />
      <defs>
        <linearGradient id="dg" x1="0" x2="1">
          <stop offset="0" stopColor="#2ED47A" />
          <stop offset="1" stopColor="#E3A821" />
        </linearGradient>
      </defs>
    </svg>
  );
}
