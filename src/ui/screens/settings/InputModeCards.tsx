import { BookOpen, Bluetooth, Check, Hand, Mic, Piano, Usb } from 'lucide-react';
import type { ReactNode } from 'react';
import { useStrings } from '../../i18n';
import { MODE_STR } from './strings';
import './shared.css';

export type PlayMode = 'midi' | 'mic' | 'touch' | 'free';

/** Little keyboard drawn into the mode illustrations. */
function KeysRow({ x, y, w, h, n }: { x: number; y: number; w: number; h: number; n: number }) {
  const kw = w / n;
  const out: ReactNode[] = [];
  for (let i = 0; i < n; i++) {
    out.push(<rect key={`w${i}`} x={x + i * kw} y={y} width={kw - 0.8} height={h} rx={1.4} fill="#fffdf9" />);
  }
  for (let i = 0; i < n - 1; i++) {
    const pc = i % 7;
    if (pc === 2 || pc === 6) continue;
    out.push(<rect key={`b${i}`} x={x + (i + 1) * kw - kw * 0.32} y={y} width={kw * 0.6} height={h * 0.58} rx={1} fill="#15121b" />);
  }
  return <>{out}</>;
}

function Tablet({ x, y, w, h, children }: { x: number; y: number; w: number; h: number; children?: ReactNode }) {
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx={5} fill="#15121b" />
      <rect x={x + 3} y={y + 3} width={w - 6} height={h - 6} rx={3} fill="#221e2a" />
      {children}
    </g>
  );
}

export function ModeArt({ mode }: { mode: PlayMode }) {
  if (mode === 'midi') {
    return (
      <svg viewBox="0 0 160 96" className="im-art" aria-hidden="true">
        <Tablet x={52} y={6} w={56} h={38}>
          <rect x={64} y={14} width={5} height={14} rx={2} fill="var(--right)" />
          <rect x={76} y={20} width={5} height={10} rx={2} fill="var(--left)" />
          <rect x={88} y={12} width={5} height={18} rx={2} fill="var(--right)" />
          <rect x={58} y={33} width={44} height={2} fill="var(--felt)" />
        </Tablet>
        <path d="M80 44 C 80 52, 112 50, 118 60" fill="none" stroke="var(--felt)" strokeWidth={2.6} strokeLinecap="round" />
        <rect x={6} y={58} width={148} height={34} rx={5} fill="#15121b" />
        <KeysRow x={10} y={64} w={140} h={25} n={14} />
        <circle cx={140} cy={61} r={1.6} fill="var(--right)" />
      </svg>
    );
  }
  if (mode === 'mic') {
    return (
      <svg viewBox="0 0 160 96" className="im-art" aria-hidden="true">
        <Tablet x={52} y={4} w={56} h={38}>
          <circle cx={80} cy={23} r={10} fill="var(--felt)" />
          <rect x={77} y={16} width={6} height={10} rx={3} fill="#fff" />
          <path d="M74.5 23 a5.5 5.5 0 0 0 11 0" fill="none" stroke="#fff" strokeWidth={1.6} strokeLinecap="round" />
        </Tablet>
        <g fill="none" stroke="var(--brass)" strokeWidth={2.2} strokeLinecap="round" className="im-waves">
          <path d="M66 52 Q80 44 94 52" />
          <path d="M60 58 Q80 47 100 58" opacity={0.7} />
          <path d="M54 64 Q80 50 106 64" opacity={0.45} />
        </g>
        <rect x={6} y={66} width={148} height={26} rx={4} fill="#5a3a2a" />
        <KeysRow x={10} y={70} w={140} h={20} n={14} />
      </svg>
    );
  }
  if (mode === 'free') {
    // the tablet only shows the notes (no microphone, no cable); a tap moves on
    return (
      <svg viewBox="0 0 160 96" className="im-art" aria-hidden="true">
        <Tablet x={46} y={4} w={68} h={44}>
          <rect x={58} y={12} width={5} height={14} rx={2} fill="var(--right)" />
          <rect x={70} y={19} width={5} height={9} rx={2} fill="var(--left)" />
          <rect x={82} y={10} width={5} height={18} rx={2} fill="var(--right)" />
          <rect x={52} y={33} width={56} height={2} fill="var(--felt)" />
          <rect x={95} y={37} width={14} height={8} rx={4} fill="var(--brass)" />
          <path d="M100 39.2 l3 1.8 -3 1.8" fill="none" stroke="#15121b" strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round" />
        </Tablet>
        <rect x={6} y={58} width={148} height={34} rx={4} fill="#5a3a2a" />
        <KeysRow x={10} y={63} w={140} h={26} n={14} />
        <circle cx={128} cy={44} r={7} fill="var(--brass)" opacity={0.28} className="im-ripple" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 160 96" className="im-art" aria-hidden="true">
      <Tablet x={14} y={8} w={132} h={80}>
        <rect x={28} y={16} width={6} height={22} rx={2} fill="var(--right)" opacity={0.9} />
        <rect x={62} y={24} width={6} height={14} rx={2} fill="var(--left)" opacity={0.9} />
        <rect x={104} y={14} width={6} height={24} rx={2} fill="var(--right)" opacity={0.9} />
        <rect x={20} y={42} width={120} height={2} fill="var(--felt)" />
        <KeysRow x={20} y={45} w={120} h={38} n={12} />
      </Tablet>
      <circle cx={71} cy={72} r={9} fill="var(--right)" opacity={0.25} className="im-ripple" />
      <circle cx={71} cy={72} r={4.5} fill="var(--right)" />
    </svg>
  );
}

/** The four ways to play, as big selectable cards. */
export function InputModeCards({
  value,
  onChange,
  status,
  compact = false,
}: {
  value: PlayMode | null;
  onChange: (m: PlayMode) => void;
  /** Optional live status line per mode (e.g. the connected piano). */
  status?: Partial<Record<PlayMode, ReactNode>>;
  /** Small horizontal cards (leaves room for a test panel below). */
  compact?: boolean;
}) {
  const t = useStrings(MODE_STR);
  const cards: { mode: PlayMode; title: string; desc: string; icon: ReactNode; extra?: ReactNode }[] = [
    {
      mode: 'midi',
      title: t('midi'),
      desc: t('midiDesc'),
      icon: <Piano size={18} />,
      extra: (
        <span className="im-tags" aria-hidden="true">
          <Usb size={14} />
          <Bluetooth size={14} />
        </span>
      ),
    },
    { mode: 'mic', title: t('mic'), desc: t('micDesc'), icon: <Mic size={18} /> },
    { mode: 'free', title: t('free'), desc: t('freeDesc'), icon: <BookOpen size={18} /> },
    { mode: 'touch', title: t('touch'), desc: t('touchDesc'), icon: <Hand size={18} /> },
  ];
  return (
    <div className="im-cq">
    <div className={`im-grid ${compact ? 'compact' : ''}`} role="group">
      {cards.map((c) => {
        const on = value === c.mode;
        return (
          <button key={c.mode} type="button" className={`im-card ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => onChange(c.mode)}>
            <span className="im-visual">
              <ModeArt mode={c.mode} />
              {c.mode === 'midi' && <span className="badge brass im-badge">{t('midiBadge')}</span>}
              {on && (
                <span className="im-check" aria-hidden="true">
                  <Check size={16} strokeWidth={3} />
                </span>
              )}
            </span>
            <span className="im-body">
              <span className="im-title">
                <span className="im-ico">{c.icon}</span>
                <span className="im-name">{c.title}</span>
                {c.extra}
              </span>
              <span className="im-desc">{c.desc}</span>
              {status?.[c.mode] && <span className="im-status">{status[c.mode]}</span>}
            </span>
          </button>
        );
      })}
    </div>
    </div>
  );
}
