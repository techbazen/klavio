import { Check, LoaderCircle, Mic, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getAudioEngine } from '../../../audio/engine';
import { noteLabel, pitchClass } from '../../../core/music';
import type { InputNoteEvent } from '../../../core/types';
import { useAppStore } from '../../appStore';
import { useStrings } from '../../i18n';
import { inputEnv } from '../settings/env';
import { InputModeCards, type PlayMode } from '../settings/InputModeCards';
import { useHeldKeys, useMicTest, useMidiTest, useTestHub } from '../settings/inputTest';
import { LevelMeter } from '../settings/LevelMeter';
import { AutoKeyboard, type KeyRange } from '../settings/MiniKeyboard';
import { litMap } from '../settings/NoteReadout';
import { StatusDot } from '../settings/ui';
import { OB } from './strings';
import { FreePanel } from '../settings/sections/FreePanel';

const ALL_CS = [24, 36, 48, 60, 72, 84, 96, 108];
const TEST_RANGE: KeyRange = { low: 48, high: 72 };
const SPARKS = Array.from({ length: 12 }, (_, i) => i * 30);

/** Live connection check: succeeds when the chosen input reports a C (any octave). */
function ConnectTest({ mode, done, onDone }: { mode: PlayMode; done: boolean; onDone: () => void }) {
  const t = useStrings(OB);
  const settings = useAppStore((s) => s.settings);
  const env = useMemo(() => inputEnv(), []);
  const hub = useTestHub();
  const midi = useMidiTest(hub, mode === 'midi' && env.secure, settings.midiInputId);
  const mic = useMicTest(hub, settings.micSensitivity);
  const [wrong, setWrong] = useState<number | null>(null);
  const [hitC, setHitC] = useState<number | null>(null);
  const doneRef = useRef(done);
  useEffect(() => {
    doneRef.current = done;
  }, [done]);

  // Listening for Cs makes microphone detection much more reliable.
  useEffect(() => mic.mic.setExpected(ALL_CS), [mic.mic]);
  const micLevel = useCallback(() => mic.mic.level, [mic.mic]);

  const onNote = useCallback(
    (e: InputNoteEvent) => {
      if (e.type !== 'on' || doneRef.current) return;
      if (pitchClass(e.midi) === 0) {
        doneRef.current = true;
        setHitC(e.midi);
        setWrong(null);
        const audio = getAudioEngine();
        const now = performance.now() / 1000 + 0.18;
        [72, 76, 79, 84].forEach((m, i) => audio.schedulePerf(m, 0.55, 0.5, now + i * 0.11));
        onDone();
      } else {
        setWrong(e.midi);
      }
    },
    [onDone],
  );
  const keys = useHeldKeys(hub, onNote);

  const lit = useMemo(() => {
    const m = litMap(keys.held, settings.leftHandColor, settings.rightHandColor);
    // show the C that was played on the test keyboard, even when it was in another octave
    if (hitC != null && done) m.set(Math.min(TEST_RANGE.high, Math.max(TEST_RANGE.low, hitC)), settings.rightHandColor);
    return m;
  }, [keys.held, hitC, done, settings.leftHandColor, settings.rightHandColor]);
  const pulse = useMemo(() => (done ? new Set<number>() : new Set(ALL_CS)), [done]);
  const labelStyle = settings.noteNames === 'none' ? 'letters' : settings.noteNames;

  const touchDown = useCallback(
    (m: number) => {
      const audio = getAudioEngine();
      void audio.resume();
      audio.noteOn(m, 0.75);
      hub.emit({ type: 'on', midi: m, velocity: 0.75, timeMs: performance.now(), source: 'touch' });
    },
    [hub],
  );
  const touchUp = useCallback(
    (m: number) => {
      getAudioEngine().noteOff(m);
      hub.emit({ type: 'off', midi: m, velocity: 0, timeMs: performance.now(), source: 'touch' });
    },
    [hub],
  );

  // ---- connection status line per mode
  let status: React.ReactNode = null;
  if (mode !== 'touch' && !env.secure) {
    status = (
      <p className="ob-test-status err">
        <StatusDot tone="err" />
        {t('insecure')}
      </p>
    );
  } else if (mode === 'midi') {
    const name = midi.devices.find((d) => midi.activeIds.includes(d.id))?.name;
    if (!midi.supported || midi.status === 'unsupported') {
      status = (
        <p className="ob-test-status err">
          <StatusDot tone="err" />
          {t('midiUnsupported')}
        </p>
      );
    } else if (midi.status === 'denied') {
      status = (
        <p className="ob-test-status err">
          <StatusDot tone="err" />
          {t('midiDenied')}
        </p>
      );
    } else if (midi.status === 'connected') {
      status = (
        <p className="ob-test-status ok">
          <StatusDot tone="ok" />
          {t('midiConnected', { name: name ?? 'MIDI' })}
        </p>
      );
    } else if (midi.status === 'no-devices' || midi.status === 'error') {
      status = (
        <div className="ob-test-status warn">
          <StatusDot tone="warn" />
          <span>
            {t('midiNone')} <span className="muted">{t('midiBt')}</span>
          </span>
          <button type="button" className="btn sm" onClick={midi.retry}>
            <RefreshCw size={16} />
            {t('midiRetry')}
          </button>
        </div>
      );
    } else {
      status = (
        <p className="ob-test-status">
          <StatusDot tone="busy" />
          {t('midiSearching')}
        </p>
      );
    }
  } else if (mode === 'mic') {
    if (mic.state === 'running') {
      status = (
        <div className="ob-test-status ok ob-mic-live">
          <StatusDot tone="ok" />
          <span>{t('micListening')}</span>
          <div className="ob-meter">
            <LevelMeter getLevel={micLevel} active label={t('micLevel')} />
          </div>
        </div>
      );
    } else if (mic.state === 'denied' || mic.state === 'error' || mic.state === 'no-device' || mic.state === 'unsupported' || mic.state === 'insecure') {
      status = (
        <div className="ob-test-status err">
          <StatusDot tone="err" />
          <span>{mic.state === 'denied' ? t('micDenied') : mic.state === 'insecure' ? t('insecure') : t('micError')}</span>
          {mic.state !== 'insecure' && mic.state !== 'unsupported' && (
            <button type="button" className="btn sm" onClick={() => void mic.start()}>
              {t('micRetry')}
            </button>
          )}
        </div>
      );
    } else {
      status = (
        <div className="ob-test-status">
          <span>{t('micAsk')}</span>
          <button type="button" className="btn primary" onClick={() => void mic.start()} disabled={mic.state === 'starting'}>
            {mic.state === 'starting' ? <LoaderCircle size={18} className="st-spin" /> : <Mic size={18} />}
            {mic.state === 'starting' ? t('micStarting') : t('micStart')}
          </button>
        </div>
      );
    }
  }

  const doneText = mode === 'midi' ? t('successMidi') : mode === 'mic' ? t('successMic') : t('successTouch');

  // On narrow screens the test sits below the cards: bring it into view.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const still = useAppStore.getState().settings.reduceMotion;
    if (r.bottom > window.innerHeight - 90) el.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
  }, []);

  return (
    <div ref={rootRef} className={`ob-test ${done ? 'done' : ''}`}>
      <div className="ob-test-top">
        <div className="ob-test-prompt" aria-live="polite">
          {done ? (
            <div className="ob-success">
              <span className="ob-success-badge" aria-hidden="true">
                <Check size={30} strokeWidth={3.2} />
                {SPARKS.map((a) => (
                  <span key={a} className="ob-spark" style={{ ['--a' as string]: `${a}deg` }} />
                ))}
              </span>
              <div>
                <div className="ob-test-title">{t('success')}</div>
                <p className="muted">{doneText}</p>
              </div>
            </div>
          ) : (
            <>
              <div className="ob-test-title">{mode === 'touch' ? t('tapC') : t('playC')}</div>
              <p className="muted">{wrong != null ? t('wrongNote', { name: noteLabel(wrong, labelStyle) }) : t('playCHint')}</p>
            </>
          )}
        </div>
        {!done && status}
      </div>
      <AutoKeyboard
        focus={null}
        fixed={TEST_RANGE}
        lit={lit}
        pulse={pulse}
        height={140}
        label={(m) => (pitchClass(m) === 0 ? noteLabel(m, labelStyle) : null)}
        onKeyDown={mode === 'touch' ? touchDown : undefined}
        onKeyUp={mode === 'touch' ? touchUp : undefined}
        ariaLabel={t('keyboardLabel')}
      />
    </div>
  );
}

export function InputStep({
  mode,
  onMode,
  done,
  onDone,
}: {
  mode: PlayMode | null;
  onMode: (m: PlayMode) => void;
  done: boolean;
  onDone: () => void;
}) {
  const t = useStrings(OB);
  return (
    <div className="ob-step-inner">
      <header className="ob-headline">
        <h1>{t('inputTitle')}</h1>
        <p className="ob-sub">{t('inputSub')}</p>
      </header>
      <InputModeCards value={mode} onChange={onMode} compact={mode !== null} />
      {mode === 'free' ? <FreePanel /> : mode ? <ConnectTest key={mode} mode={mode} done={done} onDone={onDone} /> : <p className="small muted ob-later">{t('testLater')}</p>}
    </div>
  );
}
