import { Ear, Hand, Timer, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { getAudioEngine } from '../../../audio/engine';
import type { InputHubExt } from '../../../input/hub';
import { toast, useAppStore } from '../../appStore';
import { Modal } from '../../components/common';
import { useStrings } from '../../i18n';
import type { MicTest } from './inputTest';
import { matchTaps, OnsetCollector, summarize, type CalibrationResult } from './latency';
import { updateSettings } from './persist';
import { S } from './strings';

type Phase = 'intro' | 'running' | 'result' | 'failed' | 'mic-needed';

const LISTEN = { clicks: 8, interval: 650, lead: 900 };
const TAP = { clicks: 12, interval: 600, lead: 900, warmup: 3 };

/**
 * Latency wizard. "listen": play clicks and time them through the microphone (acoustic piano).
 * "tap": the user plays along on the piano or the tap pad (MIDI / touch).
 */
export function CalibrationModal({ method, hub, mic, onClose }: { method: 'listen' | 'tap'; hub: InputHubExt; mic: MicTest | null; onClose: () => void }) {
  const t = useStrings(S);
  const [phase, setPhase] = useState<Phase>('intro');
  const [beat, setBeat] = useState(-1);
  const [result, setResult] = useState<CalibrationResult | null>(null);
  const [flash, setFlash] = useState(0);
  const cleanups = useRef<(() => void)[]>([]);
  const taps = useRef<number[]>([]);
  const cfg = method === 'listen' ? LISTEN : TAP;

  const cleanup = () => {
    for (const c of cleanups.current.splice(0)) c();
  };
  useEffect(() => cleanup, []);

  const run = async () => {
    cleanup();
    setResult(null);
    setBeat(-1);
    const audio = getAudioEngine();
    await audio.resume();
    if (method === 'listen') {
      if (!mic) return setPhase('mic-needed');
      if (mic.mic.state !== 'running') await mic.start();
      if (mic.mic.state !== 'running') return setPhase('mic-needed');
    }
    setPhase('running');

    // Make sure the clicks are clearly audible during the measurement.
    const s = useAppStore.getState().settings;
    audio.setVolumes({ master: Math.max(s.masterVolume, 0.85), metronome: 1 });
    cleanups.current.push(() => audio.setVolumes({ master: s.masterVolume, metronome: s.metronomeVolume }));

    const t0 = performance.now() + cfg.lead;
    const clicks = Array.from({ length: cfg.clicks }, (_, i) => t0 + i * cfg.interval);
    clicks.forEach((c, i) => audio.clickPerf(i === 0 || (method === 'tap' && i % 4 === 0), c / 1000));
    clicks.forEach((c, i) => {
      const id = setTimeout(() => setBeat(i), Math.max(0, c - performance.now()));
      cleanups.current.push(() => clearTimeout(id));
    });

    let collector: OnsetCollector | null = null;
    taps.current = [];
    if (method === 'listen' && mic) {
      const col = new OnsetCollector();
      collector = col;
      cleanups.current.push(mic.mic.tap((samples, end, sr) => col.push(samples, end, sr)));
    } else {
      cleanups.current.push(
        hub.on((e) => {
          if (e.type === 'on') taps.current.push(e.timeMs);
        }),
      );
    }

    const done = setTimeout(() => {
      let res: CalibrationResult | null;
      if (collector) {
        const deltas: number[] = [];
        for (const c of clicks) {
          const onset = collector.findOnset(c);
          if (onset != null) deltas.push(onset - c);
        }
        res = summarize(deltas, 5, 30);
      } else {
        const pairs = matchTaps(taps.current, clicks).filter((p) => p.index >= TAP.warmup);
        res = summarize(
          pairs.map((p) => p.delta),
          6,
          45,
        );
      }
      cleanup();
      setBeat(-1);
      setResult(res);
      setPhase(res ? 'result' : 'failed');
    }, clicks[clicks.length - 1] - performance.now() + 700);
    cleanups.current.push(() => clearTimeout(done));
  };

  const save = () => {
    if (!result) return;
    updateSettings({ latencyMs: result.ms });
    toast(t('calSaved', { n: result.ms }));
    onClose();
  };

  const tapPad = (e: React.PointerEvent) => {
    if (phase !== 'running') return;
    taps.current.push(e.timeStamp);
    setFlash((f) => f + 1);
  };

  return (
    <Modal onClose={onClose} labelledBy="cal-title">
      <div className="cal">
        <div className="cal-head">
          <span className="cal-ico" aria-hidden="true">
            <Timer size={22} />
          </span>
          <h2 id="cal-title">{t('calTitle')}</h2>
          <button type="button" className="icon-btn" aria-label={t('close')} onClick={onClose}>
            <X size={22} />
          </button>
        </div>

        {(phase === 'intro' || phase === 'mic-needed') && (
          <div className="cal-body">
            <div className="cal-method" aria-hidden="true">
              {method === 'listen' ? <Ear size={40} /> : <Hand size={40} />}
            </div>
            <p className="cal-intro">{method === 'listen' ? t('calListenIntro') : t('calTapIntro')}</p>
            {phase === 'mic-needed' && <p className="cal-warn">{t('calMicNeeded')}</p>}
          </div>
        )}

        {phase === 'running' && (
          <div className="cal-body">
            <p className="cal-intro strong" aria-live="polite">
              {method === 'listen' ? t('calListening') : t('calTapNow')}
            </p>
            <div className="cal-beats" aria-hidden="true">
              {Array.from({ length: cfg.clicks }, (_, i) => (
                <span key={i} className={`cal-beat ${i <= beat ? 'on' : ''} ${i === beat ? 'now' : ''} ${method === 'tap' && i < TAP.warmup ? 'warm' : ''}`} />
              ))}
            </div>
            {method === 'tap' && (
              <button type="button" className="cal-pad" onPointerDown={tapPad}>
                <span key={flash} className="cal-pad-ring" aria-hidden="true" />
                {t('calTapPad')}
              </button>
            )}
          </div>
        )}

        {phase === 'result' && result && (
          <div className="cal-body">
            <div className="cal-label">{t('calResult')}</div>
            <div className="cal-value num">
              {result.ms > 0 ? '+' : ''}
              {result.ms}
              <span> ms</span>
            </div>
            <p className={`cal-note ${result.reliable ? 'ok' : 'warn'}`}>{result.reliable ? t('calReliable') : t('calUnreliable')}</p>
          </div>
        )}

        {phase === 'failed' && (
          <div className="cal-body">
            <p className="cal-warn">{method === 'listen' ? t('calFailedListen') : t('calFailedTap')}</p>
          </div>
        )}

        <div className="cal-actions">
          {phase === 'result' ? (
            <>
              <button type="button" className="btn" onClick={() => void run()}>
                {t('calAgain')}
              </button>
              <button type="button" className="btn primary" onClick={save}>
                {t('calSave')}
              </button>
            </>
          ) : phase === 'running' ? (
            <button type="button" className="btn" onClick={() => { cleanup(); setPhase('intro'); setBeat(-1); }}>
              {t('calCancel')}
            </button>
          ) : (
            <>
              <button type="button" className="btn ghost" onClick={onClose}>
                {t('calCancel')}
              </button>
              <button type="button" className="btn primary" onClick={() => void run()}>
                {phase === 'failed' ? t('calAgain') : t('calStart')}
              </button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
