import { Bluetooth, Cable, Globe, LoaderCircle, Piano, RefreshCw } from 'lucide-react';
import { useMemo } from 'react';
import type { InputHubExt } from '../../../../input/hub';
import { useAppStore } from '../../../appStore';
import { useStrings } from '../../../i18n';
import type { InputEnv } from '../env';
import { useHeldKeys, type MidiTest } from '../inputTest';
import { AutoKeyboard } from '../MiniKeyboard';
import { handColorFor, litMap, NoteReadout } from '../NoteReadout';
import { S } from '../strings';
import { Group, Help, StatusDot, type Tone } from '../ui';
import { updateSettings } from '../persist';

export function MidiPanel({ hub, midi, env }: { hub: InputHubExt; midi: MidiTest; env: InputEnv }) {
  const t = useStrings(S);
  const settings = useAppStore((s) => s.settings);
  const keys = useHeldKeys(hub);
  const lit = useMemo(() => litMap(keys.held, settings.leftHandColor, settings.rightHandColor), [keys.held, settings.leftHandColor, settings.rightHandColor]);

  const connected = midi.devices.filter((d) => d.state === 'connected');
  const active = connected.filter((d) => midi.activeIds.includes(d.id));
  const supported = midi.supported && env.secure;

  let tone: Tone = 'off';
  let title = t('midiIdle');
  let hint: string | null = null;
  if (!env.secure) {
    tone = 'err';
    title = t('insecureTitle');
    hint = t('insecureHint');
  } else if (!midi.supported) {
    tone = 'err';
    title = t('midiUnsupported');
    hint = t('midiUnsupportedHint');
  } else {
    switch (midi.status) {
      case 'connecting':
        tone = 'busy';
        title = t('midiSearching');
        break;
      case 'connected':
        tone = 'ok';
        title = active.length === 1 ? t('midiConnected', { name: active[0].name }) : t('midiConnectedMany', { n: active.length });
        break;
      case 'no-devices':
        tone = 'warn';
        title = t('midiNoDevices');
        hint = t('midiNoDevicesHint');
        break;
      case 'denied':
        tone = 'err';
        title = t('midiDenied');
        hint = t('midiDeniedHint');
        break;
      case 'unsupported':
        tone = 'err';
        title = t('midiUnsupported');
        hint = t('midiUnsupportedHint');
        break;
      case 'error':
        tone = 'err';
        title = t('midiError');
        hint = t('midiErrorHint');
        break;
      case 'idle':
        break;
    }
  }

  const select = (id: string | null) => updateSettings({ midiInputId: id });
  const lastMidi = keys.last?.midi ?? null;

  return (
    <Group className="st-panel">
      <div className="st-status">
        <span className="st-status-ico" aria-hidden="true">
          <Piano size={24} />
        </span>
        <div className="st-status-text" aria-live="polite">
          <div className="st-status-title">
            <StatusDot tone={tone} />
            {title}
          </div>
          {hint && <p className="st-status-hint">{hint}</p>}
        </div>
        {supported && (
          <button type="button" className="btn sm" onClick={midi.retry} disabled={midi.status === 'connecting'}>
            {midi.status === 'connecting' ? <LoaderCircle size={18} className="st-spin" /> : <RefreshCw size={18} />}
            {t('midiRetry')}
          </button>
        )}
      </div>

      {supported && midi.devices.length > 0 && (
        <div className="st-devices">
          <div className="st-label">{t('midiDevices')}</div>
          <div role="radiogroup" aria-label={t('midiDevices')} className="st-device-list">
            <button
              type="button"
              role="radio"
              aria-checked={settings.midiInputId === null}
              className="st-device"
              onClick={() => select(null)}
            >
              <span className="st-radio" aria-hidden="true" />
              <span className="st-device-text">
                <span className="st-device-name">{t('midiAll')}</span>
                <span className="st-device-sub">{t('midiAllHint')}</span>
              </span>
            </button>
            {midi.devices.map((d) => {
              const on = d.state === 'connected';
              const listening = midi.activeIds.includes(d.id);
              return (
                <button
                  key={d.id}
                  type="button"
                  role="radio"
                  aria-checked={settings.midiInputId === d.id}
                  className="st-device"
                  onClick={() => select(d.id)}
                >
                  <span className="st-radio" aria-hidden="true" />
                  <span className="st-device-text">
                    <span className="st-device-name">
                      <StatusDot tone={on ? 'ok' : 'off'} />
                      {d.name}
                    </span>
                    <span className="st-device-sub">{[d.manufacturer, on ? null : t('midiOffline')].filter(Boolean).join(' · ') || ' '}</span>
                  </span>
                  {listening && <span className="badge right">{t('midiActive')}</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {supported && (
        <div className="st-test">
          <div className="st-test-head">
            <div>
              <div className="st-label">{t('midiTest')}</div>
              <p className="small muted">{t('midiTestHint')}</p>
            </div>
            <div className="st-test-read">
              <span className={`chip st-pedal ${keys.sustain ? 'on' : ''}`}>
                {t('midiPedal')}
              </span>
              {keys.last && (
                <span className="st-vel" title={t('midiVelocity')}>
                  <span className="st-vh">{t('midiVelocity')}</span>
                  <span className="st-vel-bar" style={{ ['--v' as string]: String(keys.last.velocity) }} aria-hidden="true" />
                  <span className="num small">{Math.round(keys.last.velocity * 127)}</span>
                </span>
              )}
            </div>
          </div>
          <div className="st-test-stage">
            <NoteReadout
              midi={lastMidi}
              strikes={keys.strikes}
              style={settings.noteNames}
              placeholder={t('midiPressKey')}
              color={lastMidi != null ? handColorFor(lastMidi, settings.leftHandColor, settings.rightHandColor) : undefined}
            />
            <AutoKeyboard focus={lastMidi} lit={lit} height={110} minWhite={16} ariaLabel={t('midiTest')} />
          </div>
        </div>
      )}

      <div className="st-helps">
        <div className="st-label">{t('helpTitle')}</div>
        <Help title={t('helpUsbTitle')} icon={<Cable size={18} />} items={[t('helpUsb1'), t('helpUsb2'), t('helpUsb3')]} />
        <Help title={t('helpBtTitle')} icon={<Bluetooth size={18} />} items={[t('helpBt1'), t('helpBt2'), t('helpBt3')]} />
        <Help title={t('helpWebTitle')} icon={<Globe size={18} />} items={[t('helpWeb1'), t('helpWeb2'), t('helpWeb3')]} />
      </div>
    </Group>
  );
}
