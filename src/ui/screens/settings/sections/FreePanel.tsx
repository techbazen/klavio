import { BookOpen, Check, ChevronLeft, ChevronRight, Footprints, GraduationCap, Music2, Trophy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useStrings } from '../../../i18n';
import { Group } from '../ui';

/** Keys that page-turner pedals and remotes send (Bluetooth pedals act as a keyboard). */
export const NEXT_KEYS = new Set(['Space', 'Enter', 'NumpadEnter', 'ArrowRight', 'ArrowDown', 'PageDown']);
export const PREV_KEYS = new Set(['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace']);

const STR = {
  nl: {
    title: 'Oefenen op je eigen piano',
    hint: 'Klavio luistert niet mee. Jij speelt op je piano, Klavio laat zien wat je speelt en hoe het verder gaat.',
    learnT: 'Leren',
    learnB: 'Klavio wacht bij elke noot. Tik op het notenveld of op Volgende, of druk op een pedaal: dan komt de volgende noot.',
    playT: 'Meespelen',
    playB: 'De noten lopen in jouw tempo door. Klavio kan zachtjes meespelen als geheugensteun.',
    starsT: 'Sterren',
    starsB: 'Je oefentijd telt mee voor je dagdoel. Sterren verdien je alleen als Klavio meeluistert (digitale piano of microfoon).',
    pedalT: 'Test je pedaal of afstandsbediening',
    pedalB: 'Een bladomslag-pedaal via Bluetooth werkt als toetsenbord. Druk er nu op:',
    pedalNext: 'Volgende noot',
    pedalPrev: 'Vorige noot',
    pedalWait: 'Nog niets ontvangen',
  },
  en: {
    title: 'Practise on your own piano',
    hint: 'Klavio does not listen. You play your piano; Klavio shows what to play and moves along.',
    learnT: 'Learn',
    learnB: 'Klavio waits at every note. Tap the note area or Next, or press a pedal, to get the next note.',
    playT: 'Play along',
    playB: 'The notes keep moving at your tempo. Klavio can play softly along as a reminder.',
    starsT: 'Stars',
    starsB: 'Your practice time counts towards your daily goal. Stars need Klavio to listen (digital piano or microphone).',
    pedalT: 'Test your pedal or remote',
    pedalB: 'A Bluetooth page-turner pedal acts as a keyboard. Press it now:',
    pedalNext: 'Next note',
    pedalPrev: 'Previous note',
    pedalWait: 'Nothing received yet',
  },
};

/** Settings / onboarding panel for practising on a real piano without listening. */
export function FreePanel({ showPedalTest = true }: { showPedalTest?: boolean }) {
  const t = useStrings(STR);
  const [last, setLast] = useState<'next' | 'prev' | null>(null);
  const [pulse, setPulse] = useState(0);
  useEffect(() => {
    if (!showPedalTest) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      // do not steal Enter/Space from buttons and fields
      if (el && /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(el.tagName) && (e.code === 'Space' || e.code.endsWith('Enter') || e.code === 'Backspace')) return;
      const kind = NEXT_KEYS.has(e.code) ? 'next' : PREV_KEYS.has(e.code) ? 'prev' : null;
      if (!kind) return;
      e.preventDefault();
      setLast(kind);
      setPulse((p) => p + 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showPedalTest]);

  const rows = [
    { icon: <GraduationCap size={20} />, title: t('learnT'), body: t('learnB') },
    { icon: <Music2 size={20} />, title: t('playT'), body: t('playB') },
    { icon: <Trophy size={20} />, title: t('starsT'), body: t('starsB') },
  ];
  return (
    <Group className="st-panel">
      <div className="st-status">
        <span className="st-status-ico" aria-hidden="true">
          <BookOpen size={24} />
        </span>
        <div className="st-status-text">
          <div className="st-status-title">{t('title')}</div>
          <p className="st-status-hint">{t('hint')}</p>
        </div>
      </div>
      <ul className="fp-rows">
        {rows.map((r) => (
          <li key={r.title}>
            <span className="fp-ico" aria-hidden="true">
              {r.icon}
            </span>
            <span>
              <strong>{r.title}</strong>
              <span className="muted">{r.body}</span>
            </span>
          </li>
        ))}
      </ul>
      {showPedalTest && (
        <div className="fp-pedal">
          <span className="fp-ico" aria-hidden="true">
            <Footprints size={20} />
          </span>
          <span className="fp-pedal-text">
            <strong>{t('pedalT')}</strong>
            <span className="muted">{t('pedalB')}</span>
          </span>
          <span key={pulse} className={`fp-pedal-state ${last ? 'on' : ''}`} role="status">
            {last === 'next' ? (
              <>
                <Check size={16} /> {t('pedalNext')} <ChevronRight size={16} />
              </>
            ) : last === 'prev' ? (
              <>
                <Check size={16} /> <ChevronLeft size={16} /> {t('pedalPrev')}
              </>
            ) : (
              t('pedalWait')
            )}
          </span>
        </div>
      )}
    </Group>
  );
}
