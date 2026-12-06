import { GraduationCap, Hand, Headphones, Play } from 'lucide-react';
import type { HandsSel, PracticeMode } from '../../../core/types';
import { useStrings } from '../../i18n';
import './home.css';

const STR = {
  nl: {
    left: 'Links',
    right: 'Rechts',
    both: 'Beide handen',
    leftAria: 'Linkerhand',
    rightAria: 'Rechterhand',
    learn: 'Leren',
    play: 'Meespelen',
    listen: 'Luisteren',
    tempo: '{n}% tempo',
  },
  en: {
    left: 'Left',
    right: 'Right',
    both: 'Both hands',
    leftAria: 'Left hand',
    rightAria: 'Right hand',
    learn: 'Learn',
    play: 'Play along',
    listen: 'Listen',
    tempo: '{n}% tempo',
  },
};

/** Coloured hand badge: left = blue, right = green, both = split dot. */
export function HandsBadge({ hands, compact }: { hands: HandsSel; compact?: boolean }) {
  const t = useStrings(STR);
  if (hands === 'both') {
    return (
      <span className="badge hm-both-badge">
        <span className="hm-hand-dots" aria-hidden="true">
          <i className="l" />
          <i className="r" />
        </span>
        {t('both')}
      </span>
    );
  }
  const left = hands === 'L';
  return (
    <span className={`badge ${left ? 'left' : 'right'}`}>
      <Hand size={13} strokeWidth={2.4} aria-hidden="true" style={left ? { transform: 'scaleX(-1)' } : undefined} />
      {compact ? (
        <>
          <span aria-hidden="true">{left ? 'L' : 'R'}</span>
          <span className="kl-vh">{t(left ? 'leftAria' : 'rightAria')}</span>
        </>
      ) : (
        t(left ? 'left' : 'right')
      )}
    </span>
  );
}

/** Which hands a song uses, as compact L / R badges. */
export function SongHandsBadges({ hands }: { hands: { L: boolean; R: boolean } }) {
  return (
    <span className="row hm-hands" style={{ gap: 4 }}>
      {hands.L && <HandsBadge hands="L" compact />}
      {hands.R && <HandsBadge hands="R" compact />}
    </span>
  );
}

export function ModeBadge({ mode }: { mode: PracticeMode }) {
  const t = useStrings(STR);
  const Icon = mode === 'learn' ? GraduationCap : mode === 'play' ? Play : Headphones;
  const cls = mode === 'learn' ? 'felt' : mode === 'play' ? 'brass' : '';
  return (
    <span className={`badge ${cls}`}>
      <Icon size={13} strokeWidth={2.4} aria-hidden="true" />
      {t(mode)}
    </span>
  );
}

export function TempoBadge({ speed }: { speed: number }) {
  const t = useStrings(STR);
  return <span className="badge">{t('tempo', { n: Math.round(speed * 100) })}</span>;
}
