import { CircleCheck, LoaderCircle, Metronome, Piano, Play, Speaker, Volume2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { getAudioEngine } from '../../../../audio/engine';
import type { AppSettings } from '../../../../core/types';
import { useAppStore } from '../../../appStore';
import { Toggle } from '../../../components/common';
import { useStrings } from '../../../i18n';
import { updateSettings } from '../persist';
import { S } from '../strings';
import { Group, Row, SectionHead, SliderRow } from '../ui';

type Channel = 'master' | 'piano' | 'metronome';

function playTest(kind: Channel) {
  const audio = getAudioEngine();
  void audio.resume().then(() => {
    const now = performance.now() / 1000 + 0.06;
    if (kind === 'metronome') {
      for (let i = 0; i < 4; i++) audio.clickPerf(i === 0, now + i * 0.5);
    } else if (kind === 'piano') {
      [60, 64, 67, 72].forEach((m, i) => audio.schedulePerf(m, 0.72, 0.9, now + i * 0.22));
    } else {
      [48, 60, 64, 67].forEach((m) => audio.schedulePerf(m, 0.7, 1.4, now));
    }
  });
}

function useLoadProgress(): number {
  const [p, setP] = useState(() => getAudioEngine().loadProgress);
  useEffect(() => getAudioEngine().onLoadProgress(setP), []);
  return p;
}

export function SoundSection({ headingId }: { headingId: string }) {
  const t = useStrings(S);
  const s = useAppStore((st) => st.settings);
  const progress = useLoadProgress();
  const loading = progress < 1;
  const { masterVolume, pianoVolume, metronomeVolume } = s;
  useEffect(() => {
    // the test buttons must sound at the volumes shown, even before the player ever ran
    getAudioEngine().setVolumes({ master: masterVolume, piano: pianoVolume, metronome: metronomeVolume });
  }, [masterVolume, pianoVolume, metronomeVolume]);

  const rows: { key: Channel; field: 'masterVolume' | 'pianoVolume' | 'metronomeVolume'; label: string; icon: React.ReactNode }[] = [
    { key: 'master', field: 'masterVolume', label: t('sndMaster'), icon: <Volume2 size={20} /> },
    { key: 'piano', field: 'pianoVolume', label: t('sndPiano'), icon: <Piano size={20} /> },
    { key: 'metronome', field: 'metronomeVolume', label: t('sndMetronome'), icon: <Metronome size={20} /> },
  ];

  return (
    <div className="st-section">
      <SectionHead id={headingId} title={t('sndTitle')} sub={t('sndSub')} />
      <Group
        aside={
          <span className={`snd-load ${loading ? '' : 'ok'}`} aria-live="polite">
            {loading ? <LoaderCircle size={16} className="st-spin" /> : <CircleCheck size={16} />}
            {loading ? t('sndLoading', { n: Math.round(progress * 100) }) : t('sndReady')}
          </span>
        }
      >
        {rows.map((r) => {
          const v = Math.round(s[r.field] * 100);
          return (
            <SliderRow
              key={r.key}
              label={r.label}
              icon={r.icon}
              value={v}
              min={0}
              max={100}
              step={1}
              display={v === 0 ? t('sndMuted') : `${v}%`}
              onChange={(n) => {
                const patch: Partial<AppSettings> = {};
                patch[r.field] = n / 100;
                updateSettings(patch, 250);
              }}
              trailing={
                <button
                  type="button"
                  className="icon-btn snd-test"
                  aria-label={t('sndTest', { name: r.label.toLowerCase() })}
                  onClick={() => playTest(r.key)}
                >
                  <Play size={20} />
                </button>
              }
            />
          );
        })}
      </Group>
      <Group>
        <Row
          icon={<Speaker size={20} />}
          label={t('echo')}
          hint={t('echoHint')}
          control={<Toggle checked={s.midiOutputEcho} label={t('echo')} onChange={(v) => updateSettings({ midiOutputEcho: v })} />}
        />
      </Group>
    </div>
  );
}
