import { Gauge, Hand, RotateCcw, Timer } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { getAudioEngine } from '../../../../audio/engine';
import type { InputHubExt } from '../../../../input/hub';
import { useAppStore } from '../../../appStore';
import { useStrings } from '../../../i18n';
import { CalibrationModal } from '../CalibrationModal';
import { inputEnv } from '../env';
import { InputModeCards, type PlayMode } from '../InputModeCards';
import { useHeldKeys, useMicTest, useMidiTest, useTestHub, type MicTest, type MidiTest } from '../inputTest';
import { LATENCY_MAX, LATENCY_MIN } from '../latency';
import { AutoKeyboard } from '../MiniKeyboard';
import { litMap } from '../NoteReadout';
import { noteLabel } from '../../../../core/music';
import { updateSettings } from '../persist';
import { S } from '../strings';
import { Group, SectionHead, SliderRow } from '../ui';
import { MicPanel } from './MicPanel';
import { MidiPanel } from './MidiPanel';
import { FreePanel } from './FreePanel';

function TouchPanel({ hub }: { hub: InputHubExt }) {
  const t = useStrings(S);
  const settings = useAppStore((s) => s.settings);
  const keys = useHeldKeys(hub);
  const lit = useMemo(() => litMap(keys.held, settings.leftHandColor, settings.rightHandColor), [keys.held, settings.leftHandColor, settings.rightHandColor]);
  const down = useCallback(
    (midi: number) => {
      const audio = getAudioEngine();
      void audio.resume();
      audio.noteOn(midi, 0.75);
      hub.emit({ type: 'on', midi, velocity: 0.75, timeMs: performance.now(), source: 'touch' });
    },
    [hub],
  );
  const up = useCallback(
    (midi: number) => {
      getAudioEngine().noteOff(midi);
      hub.emit({ type: 'off', midi, velocity: 0, timeMs: performance.now(), source: 'touch' });
    },
    [hub],
  );
  const style = settings.noteNames === 'none' ? 'letters' : settings.noteNames;
  return (
    <Group className="st-panel">
      <div className="st-status">
        <span className="st-status-ico" aria-hidden="true">
          <Hand size={24} />
        </span>
        <div className="st-status-text">
          <div className="st-status-title">{t('touchTitle')}</div>
          <p className="st-status-hint">{t('touchHint')}</p>
        </div>
      </div>
      <div className="st-test">
        <div className="st-label">{t('touchTry')}</div>
        <AutoKeyboard
          focus={null}
          fixed={{ low: 60, high: 72 + 12 }}
          lit={lit}
          height={140}
          minWhite={30}
          label={(m) => (settings.keyboardLabels ? noteLabel(m, style) : null)}
          onKeyDown={down}
          onKeyUp={up}
          ariaLabel={t('touchTry')}
        />
      </div>
    </Group>
  );
}

function LatencyCard({ method, hub, mic }: { method: 'listen' | 'tap'; hub: InputHubExt; mic: MicTest | null }) {
  const t = useStrings(S);
  const latency = useAppStore((s) => s.settings.latencyMs);
  const [open, setOpen] = useState(false);
  return (
    <Group
      title={
        <span className="row" style={{ gap: 10 }}>
          <Timer size={20} aria-hidden="true" />
          {t('latTitle')}
        </span>
      }
      aside={
        <button type="button" className="btn sm primary" onClick={() => setOpen(true)}>
          <Gauge size={18} />
          {t('latCalibrate')}
        </button>
      }
    >
      <p className="muted st-group-sub">{t('latSub')}</p>
      <SliderRow
        label={t('latManual')}
        value={latency}
        min={LATENCY_MIN}
        max={LATENCY_MAX}
        step={5}
        display={t('latValue', { n: latency > 0 ? `+${latency}` : latency })}
        minLabel={`${LATENCY_MIN} ms`}
        maxLabel={`+${LATENCY_MAX} ms`}
        onChange={(v) => updateSettings({ latencyMs: v }, 300)}
        trailing={
          latency !== 0 ? (
            <button type="button" className="btn sm ghost" onClick={() => updateSettings({ latencyMs: 0 })}>
              <RotateCcw size={16} />
              {t('latReset')}
            </button>
          ) : undefined
        }
      />
      {open && <CalibrationModal method={method} hub={hub} mic={mic} onClose={() => setOpen(false)} />}
    </Group>
  );
}

export function InputSection({ headingId }: { headingId: string }) {
  const t = useStrings(S);
  const mode = useAppStore((s) => s.settings.inputMode);
  const deviceId = useAppStore((s) => s.settings.midiInputId);
  const sensitivity = useAppStore((s) => s.settings.micSensitivity);
  const env = useMemo(() => inputEnv(), []);
  const hub = useTestHub();
  const midiOn = mode === 'midi' || mode === 'auto';
  const midi: MidiTest = useMidiTest(hub, midiOn && env.secure, deviceId);
  const mic = useMicTest(hub, sensitivity);

  const pick = (m: PlayMode) => {
    if (m !== 'mic' && mic.state === 'running') mic.stop();
    updateSettings({ inputMode: m });
  };

  const connectedName = midi.status === 'connected' ? midi.devices.find((d) => midi.activeIds.includes(d.id))?.name : undefined;

  return (
    <div className="st-section">
      <SectionHead id={headingId} title={t('inTitle')} sub={t('inSub')} />
      <div className="st-label st-label-lg">{t('inHow')}</div>
      <InputModeCards
        value={mode === 'auto' ? null : mode}
        onChange={pick}
        status={connectedName ? { midi: <>{t('midiConnected', { name: connectedName })}</> } : undefined}
      />
      {mode === 'auto' && <p className="small muted st-note">{t('inAutoHint')}</p>}
      {midiOn && <MidiPanel hub={hub} midi={midi} env={env} />}
      {mode === 'mic' && <MicPanel hub={hub} mic={mic} env={env} />}
      {mode === 'touch' && <TouchPanel hub={hub} />}
      {mode === 'free' && <FreePanel />}
      {mode !== 'free' && <LatencyCard method={mode === 'mic' ? 'listen' : 'tap'} hub={hub} mic={mode === 'mic' ? mic : null} />}
    </div>
  );
}
