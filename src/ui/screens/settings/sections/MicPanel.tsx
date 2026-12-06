import { Ear, Headphones, LoaderCircle, Mic, MicOff, Music2, Square, VolumeX } from 'lucide-react';
import { useCallback, useMemo } from 'react';
import type { InputHubExt } from '../../../../input/hub';
import { useAppStore } from '../../../appStore';
import { useStrings } from '../../../i18n';
import type { InputEnv } from '../env';
import { useHeldKeys, type MicTest } from '../inputTest';
import { LevelMeter } from '../LevelMeter';
import { AutoKeyboard } from '../MiniKeyboard';
import { handColorFor, litMap, NoteReadout } from '../NoteReadout';
import { updateSettings } from '../persist';
import { S } from '../strings';
import { Callout, Group, SliderRow, StatusDot } from '../ui';

export function MicPanel({ hub, mic, env }: { hub: InputHubExt; mic: MicTest; env: InputEnv }) {
  const t = useStrings(S);
  const settings = useAppStore((s) => s.settings);
  const keys = useHeldKeys(hub);
  const lit = useMemo(() => litMap(keys.held, settings.leftHandColor, settings.rightHandColor), [keys.held, settings.leftHandColor, settings.rightHandColor]);
  const getLevel = useCallback(() => mic.mic.level, [mic.mic]);
  const running = mic.state === 'running';
  const lastMidi = keys.last?.source === 'mic' ? keys.last.midi : null;

  let body;
  if (!env.secure || mic.state === 'insecure') {
    body = <Callout tone="err" title={t('insecureTitle')}>{t('insecureHint')}</Callout>;
  } else if (!env.mic || mic.state === 'unsupported') {
    body = <Callout tone="err" title={t('micUnsupported')} />;
  } else if (mic.state === 'denied' || mic.state === 'no-device' || mic.state === 'error') {
    const title = mic.state === 'denied' ? t('micDenied') : mic.state === 'no-device' ? t('micNoDevice') : t('micError');
    const hint = mic.state === 'denied' ? t('micDeniedHint') : mic.state === 'no-device' ? t('micNoDeviceHint') : undefined;
    body = (
      <Callout
        tone="err"
        icon={<MicOff size={20} />}
        title={title}
        action={
          <button type="button" className="btn sm" onClick={() => void mic.start()}>
            {t('micRetry')}
          </button>
        }
      >
        {hint}
      </Callout>
    );
  } else if (!running) {
    body = (
      <div className="mp-off">
        <span className="mp-off-ico" aria-hidden="true">
          <Mic size={30} />
        </span>
        <div>
          <div className="st-status-title">{t('micOff')}</div>
          <p className="st-status-hint">{t('micOffHint')}</p>
        </div>
        <button type="button" className="btn primary" onClick={() => void mic.start()} disabled={mic.state === 'starting'}>
          {mic.state === 'starting' ? <LoaderCircle size={20} className="st-spin" /> : <Mic size={20} />}
          {mic.state === 'starting' ? t('micStarting') : t('micStart')}
        </button>
      </div>
    );
  } else {
    body = (
      <>
        <div className="st-status">
          <span className="st-status-ico live" aria-hidden="true">
            <Mic size={24} />
          </span>
          <div className="st-status-text">
            <div className="st-status-title">
              <StatusDot tone="ok" />
              {t('micOn')}
            </div>
          </div>
          <button type="button" className="btn sm" onClick={mic.stop}>
            <Square size={16} />
            {t('micStop')}
          </button>
        </div>
        <div className="mp-level">
          <span className="st-label">{t('micLevel')}</span>
          <LevelMeter getLevel={getLevel} active={running} label={t('micLevel')} />
        </div>
        <div className="st-test-stage">
          <NoteReadout
            midi={lastMidi}
            strikes={keys.strikes}
            style={settings.noteNames}
            placeholder={t('micPlayNote')}
            caption={lastMidi != null ? t('micHeard') : undefined}
            color={lastMidi != null ? handColorFor(lastMidi, settings.leftHandColor, settings.rightHandColor) : undefined}
          />
          <AutoKeyboard focus={lastMidi} lit={lit} height={110} minWhite={16} ariaLabel={t('micHeard')} />
        </div>
      </>
    );
  }

  return (
    <Group className="st-panel">
      {body}
      <SliderRow
        label={t('micSensitivity')}
        icon={<Ear size={20} />}
        value={Math.round(settings.micSensitivity * 100)}
        min={0}
        max={100}
        step={5}
        display={`${Math.round(settings.micSensitivity * 100)}%`}
        minLabel={t('micLess')}
        maxLabel={t('micMore')}
        onChange={(v) => updateSettings({ micSensitivity: v / 100 }, 300)}
      />
      <p className="small muted st-note">{t('micSensHint')}</p>
      <div className="mp-tips">
        <div className="st-label">{t('tipsTitle')}</div>
        <ul>
          <li>
            <span className="mp-tip-ico" aria-hidden="true">
              <Music2 size={18} />
            </span>
            {t('tipStand')}
          </li>
          <li>
            <span className="mp-tip-ico" aria-hidden="true">
              <VolumeX size={18} />
            </span>
            {t('tipQuiet')}
          </li>
          <li>
            <span className="mp-tip-ico" aria-hidden="true">
              <span className="mp-a440">A</span>
            </span>
            {t('tipTuned')}
          </li>
          <li>
            <span className="mp-tip-ico" aria-hidden="true">
              <Headphones size={18} />
            </span>
            {t('tipHeadphones')}
          </li>
        </ul>
      </div>
    </Group>
  );
}
