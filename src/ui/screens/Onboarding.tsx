import { ArrowRight, BookOpen, Check, ChevronLeft, Hand, Music2, Piano, Sparkles, Sprout } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { getAudioEngine } from '../../audio/engine';
import { useAppStore } from '../appStore';
import { Logo } from '../components/Logo';
import { useStrings } from '../i18n';
import { navigate } from '../router';
import { InputStep } from './onboarding/InputStep';
import { LEVEL_PRESETS, type Level } from './onboarding/levels';
import { OB } from './onboarding/strings';
import { WelcomeArt } from './onboarding/WelcomeArt';
import { GoalPicker } from './settings/GoalPicker';
import type { PlayMode } from './settings/InputModeCards';
import { flushSettings, updateSettings } from './settings/persist';
import { LanguageCards } from './settings/sections/LanguageSection';
import { MODE_STR } from './settings/strings';
import './onboarding/onboarding.css';

const STEPS = 4;

function Welcome() {
  const t = useStrings(OB);
  const s = useAppStore((st) => st.settings);
  const feats: { icon: ReactNode; title: string; sub: string }[] = [
    { icon: <Music2 size={22} />, title: t('featSongs'), sub: t('featSongsSub') },
    { icon: <Piano size={22} />, title: t('featPiano'), sub: t('featPianoSub') },
    { icon: <Sparkles size={22} />, title: t('featCoach'), sub: t('featCoachSub') },
  ];
  return (
    <div className="ob-welcome">
      <div className="ob-art-wrap">
        <WelcomeArt left={s.leftHandColor} right={s.rightHandColor} still={s.reduceMotion} label={t('artLabel')} />
      </div>
      <div className="ob-welcome-text">
        <Logo size={56} withText />
        <h1 className="ob-promise">{t('promise')}</h1>
        <p className="ob-sub">{t('welcomeSub')}</p>
        <ul className="ob-feats">
          {feats.map((f) => (
            <li key={f.title}>
              <span className="ob-feat-ico" aria-hidden="true">
                {f.icon}
              </span>
              <span>
                <strong>{f.title}</strong>
                <span className="muted">{f.sub}</span>
              </span>
            </li>
          ))}
        </ul>
        <div className="ob-lang">
          <span className="st-label">{t('language')}</span>
          <LanguageCards compact />
        </div>
      </div>
    </div>
  );
}

function LevelStep({ level, onLevel }: { level: Level | null; onLevel: (l: Level) => void }) {
  const t = useStrings(OB);
  const cards: { id: Level; icon: ReactNode; title: string; desc: string; tags: string[]; tone: string }[] = [
    { id: 'never', icon: <Sprout size={34} />, title: t('levelNever'), desc: t('levelNeverDesc'), tags: [t('tagNamesNotes'), t('tagFingers'), t('tagWaterfall')], tone: 'right' },
    { id: 'some', icon: <Hand size={34} />, title: t('levelSome'), desc: t('levelSomeDesc'), tags: [t('tagNamesKeys'), t('tagFingers'), t('tagWaterfall')], tone: 'brass' },
    { id: 'reader', icon: <BookOpen size={34} />, title: t('levelReader'), desc: t('levelReaderDesc'), tags: [t('tagSplit'), t('tagClean')], tone: 'left' },
  ];
  return (
    <div className="ob-step-inner">
      <header className="ob-headline">
        <h1>{t('levelTitle')}</h1>
        <p className="ob-sub">{t('levelSub')}</p>
      </header>
      <div className="ob-levels-cq">
        <div className="ob-levels" role="radiogroup" aria-label={t('levelTitle')}>
          {cards.map((c) => {
            const on = level === c.id;
            return (
              <button key={c.id} type="button" role="radio" aria-checked={on} className={`ob-level ${c.tone} ${on ? 'on' : ''}`} onClick={() => onLevel(c.id)}>
                <span className="ob-level-ico" aria-hidden="true">
                  {c.icon}
                </span>
                {on && (
                  <span className="ob-level-check" aria-hidden="true">
                    <Check size={16} strokeWidth={3} />
                  </span>
                )}
                <span className="ob-level-title">{c.title}</span>
                <span className="ob-level-desc">{c.desc}</span>
                <span className="ob-level-tags">
                  {c.tags.map((tag) => (
                    <span key={tag} className="badge">
                      {tag}
                    </span>
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function GoalStep({ level, mode }: { level: Level | null; mode: PlayMode | null }) {
  const t = useStrings(OB);
  const tm = useStrings(MODE_STR);
  const goal = useAppStore((s) => s.settings.dailyGoalMin);
  const levelName = level === 'never' ? t('levelNever') : level === 'some' ? t('levelSome') : level === 'reader' ? t('levelReader') : t('notChosen');
  const modeName = mode ? tm(mode) : t('notChosen');
  return (
    <div className="ob-step-inner">
      <header className="ob-headline">
        <h1>{t('goalTitle')}</h1>
        <p className="ob-sub">{t('goalSub')}</p>
      </header>
      <GoalPicker value={goal} onChange={(n) => updateSettings({ dailyGoalMin: n })} />
      <section className="ob-summary" aria-label={t('summary')}>
        <div>
          <span className="st-label">{t('sumLevel')}</span>
          <strong>{levelName}</strong>
        </div>
        <div>
          <span className="st-label">{t('sumInput')}</span>
          <strong>{modeName}</strong>
        </div>
        <div>
          <span className="st-label">{t('sumGoal')}</span>
          <strong>{t('sumGoalVal', { n: goal })}</strong>
        </div>
      </section>
    </div>
  );
}

export default function Onboarding() {
  const t = useStrings(OB);
  const reduceMotion = useAppStore((s) => s.settings.reduceMotion);
  const initialMode = useAppStore((s) => s.settings.inputMode);
  const [step, setStep] = useState(0);
  const [reached, setReached] = useState(0);
  const [dir, setDir] = useState<'fwd' | 'back'>('fwd');
  const [level, setLevel] = useState<Level | null>(null);
  const [mode, setMode] = useState<PlayMode | null>(initialMode === 'auto' ? null : initialMode);
  const [connected, setConnected] = useState(false);

  const go = (n: number) => {
    const next = Math.max(0, Math.min(STEPS - 1, n));
    setDir(next >= step ? 'fwd' : 'back');
    setStep(next);
    setReached((r) => Math.max(r, next));
    document.querySelector('.ob-stage')?.scrollTo({ top: 0 });
  };

  const finish = () => {
    updateSettings({ onboarded: true });
    void flushSettings();
    navigate({ name: 'home' }, { replace: true });
  };

  const next = () => {
    if (step === 0) void getAudioEngine().resume(); // unlock sound inside this tap
    if (step === STEPS - 1) finish();
    else go(step + 1);
  };

  const pickLevel = (l: Level) => {
    setLevel(l);
    updateSettings(LEVEL_PRESETS[l]);
  };

  const pickMode = (m: PlayMode) => {
    void getAudioEngine().resume();
    if (m !== mode) setConnected(false);
    setMode(m);
    updateSettings({ inputMode: m });
  };

  const canNext = step !== 1 || level !== null;
  const primaryLabel = step === 0 ? t('start') : step === STEPS - 1 ? t('finish') : t('next');

  let content: ReactNode;
  switch (step) {
    case 0:
      content = <Welcome />;
      break;
    case 1:
      content = <LevelStep level={level} onLevel={pickLevel} />;
      break;
    case 2:
      content = <InputStep mode={mode} onMode={pickMode} done={connected} onDone={() => setConnected(true)} />;
      break;
    default:
      content = <GoalStep level={level} mode={mode} />;
  }

  return (
    <div className={`ob ${reduceMotion ? 'ob-rm' : ''}`}>
      <header className="ob-top">
        <span className={`ob-top-logo ${step === 0 ? 'hide' : ''}`}>
          <Logo size={36} withText />
        </span>
        <ol className="ob-dots" aria-label={t('progress', { n: step + 1, total: STEPS })}>
          {Array.from({ length: STEPS }, (_, i) => (
            <li key={i}>
              <button
                type="button"
                className={`ob-dot ${i === step ? 'now' : ''} ${i < step ? 'done' : ''}`}
                aria-label={t('goToStep', { n: i + 1 })}
                aria-current={i === step ? 'step' : undefined}
                disabled={i > reached}
                onClick={() => go(i)}
              />
            </li>
          ))}
        </ol>
        <button type="button" className="btn ghost ob-skip" onClick={finish}>
          {t('skip')}
        </button>
      </header>

      <div className="ob-stage">
        <div className={`ob-step ${dir}`} key={step}>
          {content}
        </div>
      </div>

      <footer className="ob-foot">
        {step > 0 ? (
          <button type="button" className="btn ghost big ob-back" onClick={() => go(step - 1)}>
            <ChevronLeft size={22} />
            {t('back')}
          </button>
        ) : (
          <span />
        )}
        <span className="ob-foot-hint small muted" aria-live="polite">
          {!canNext ? t('levelPick') : step === 2 && mode && !connected ? t('testLater') : ''}
        </span>
        <button type="button" className={`btn primary big ob-next ${step === 2 && connected ? 'glow' : ''}`} onClick={next} disabled={!canNext}>
          {primaryLabel}
          <ArrowRight size={22} />
        </button>
      </footer>
    </div>
  );
}
