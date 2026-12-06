import { Check, Hash, Sparkles, Type } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { isBlack, noteLabel } from '../../../../core/music';
import type { AppSettings, NoteNameStyle } from '../../../../core/types';
import { useAppStore } from '../../../appStore';
import { Segmented, Toggle } from '../../../components/common';
import { useStrings } from '../../../i18n';
import { updateSettings } from '../persist';
import { S } from '../strings';
import { Group, Row, SectionHead } from '../ui';

export const HAND_PRESETS = {
  standard: { left: '#3D8BFF', right: '#2ED47A' },
  colorblind: { left: '#0072B2', right: '#E69F00' },
} as const;

export function presetOf(s: Pick<AppSettings, 'leftHandColor' | 'rightHandColor'>): keyof typeof HAND_PRESETS | null {
  for (const [k, v] of Object.entries(HAND_PRESETS)) {
    if (v.left.toLowerCase() === s.leftHandColor.toLowerCase() && v.right.toLowerCase() === s.rightHandColor.toLowerCase()) {
      return k as keyof typeof HAND_PRESETS;
    }
  }
  return null;
}

/** Falling notes over a keyboard, rendered with the current display settings. */
export function NotesPreview({
  style,
  fingers,
  keyLabels,
  left,
  right,
  label,
}: {
  style: NoteNameStyle;
  fingers: boolean;
  keyLabels: boolean;
  left: string;
  right: string;
  label: string;
}) {
  const low = 48; // C3
  const high = 71; // B4
  const whites: number[] = [];
  for (let m = low; m <= high; m++) if (!isBlack(m)) whites.push(m);
  const W = 560;
  const H = 230;
  const kw = W / whites.length;
  const keyTop = 140;
  const xOf = (midi: number) => whites.indexOf(midi) * kw;
  const blocks: { midi: number; y: number; h: number; hand: 'L' | 'R'; finger: number }[] = [
    { midi: 48, y: 70, h: 64, hand: 'L', finger: 5 },
    { midi: 55, y: 8, h: 54, hand: 'L', finger: 1 },
    { midi: 60, y: 82, h: 54, hand: 'R', finger: 1 },
    { midi: 64, y: 18, h: 54, hand: 'R', finger: 3 },
    // still entering the stage: only its bottom edge is visible, so no text on it
    { midi: 67, y: -36, h: 50, hand: 'R', finger: 5 },
  ];
  const clipId = `dp-clip-${useId().replace(/:/g, '')}`;
  const keyStyle: NoteNameStyle = style === 'none' ? 'letters' : style;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="dp-preview" role="img" aria-label={label}>
      <defs>
        <clipPath id={clipId}>
          <rect x={0} y={0} width={W} height={keyTop} rx={14} />
        </clipPath>
      </defs>
      <rect x={0} y={0} width={W} height={keyTop} rx={14} fill="var(--ebony)" />
      {whites.map((m, i) =>
        m % 12 === 0 ? <line key={`l${m}`} x1={i * kw} x2={i * kw} y1={0} y2={keyTop} stroke="rgba(255,255,255,0.08)" /> : null,
      )}
      <g clipPath={`url(#${clipId})`}>
        {blocks.map((b) => {
          const x = xOf(b.midi) + 5;
          const w = kw - 10;
          const whole = b.y >= 0;
          const name = whole ? noteLabel(b.midi, style) : null;
          return (
            <g key={b.midi} className="dp-block">
              <rect x={x} y={b.y} width={w} height={b.h} rx={7} fill={b.hand === 'L' ? left : right} />
              {fingers && whole && (
                <>
                  <circle cx={x + w / 2} cy={b.y + 13} r={10} fill="rgba(21,18,27,0.85)" />
                  <text x={x + w / 2} y={b.y + 17.5} textAnchor="middle" className="dp-finger">
                    {b.finger}
                  </text>
                </>
              )}
              {name && (
                <text x={x + w / 2} y={b.y + b.h - 8} textAnchor="middle" className="dp-name">
                  {name}
                </text>
              )}
            </g>
          );
        })}
      </g>
      <rect x={0} y={keyTop - 4} width={W} height={5} fill="var(--felt-deep)" />
      {whites.map((m, i) => {
        const hit = blocks.find((b) => b.midi === m && b.y + b.h >= keyTop - 6);
        return (
          <g key={m}>
            <rect
              x={i * kw + 0.75}
              y={keyTop + 1}
              width={kw - 1.5}
              height={H - keyTop - 2}
              rx={5}
              fill={hit ? (hit.hand === 'L' ? left : right) : '#fffdf9'}
              stroke="var(--line-2)"
            />
            {keyLabels && (
              <text x={i * kw + kw / 2} y={H - 12} textAnchor="middle" className="dp-key">
                {noteLabel(m, keyStyle)}
              </text>
            )}
          </g>
        );
      })}
      {whites.slice(0, -1).map((m, i) =>
        isBlack(m + 1) ? <rect key={`b${m}`} x={(i + 1) * kw - kw * 0.3} y={keyTop + 1} width={kw * 0.6} height={(H - keyTop) * 0.6} rx={3} fill="var(--ebony)" /> : null,
      )}
    </svg>
  );
}

function ViewArt({ view }: { view: AppSettings['defaultView'] }) {
  const waterfall = (y: number, h: number) => (
    <g>
      <rect x={0} y={y} width={120} height={h} fill="var(--ebony)" />
      <rect x={18} y={y + h * 0.1} width={10} height={h * 0.4} rx={3} fill="var(--left)" />
      <rect x={44} y={y + h * 0.35} width={10} height={h * 0.3} rx={3} fill="var(--right)" />
      <rect x={70} y={y + h * 0.05} width={10} height={h * 0.32} rx={3} fill="var(--right)" />
      <rect x={92} y={y + h * 0.45} width={10} height={h * 0.25} rx={3} fill="var(--right)" />
      <rect x={0} y={y + h - 14} width={120} height={2} fill="var(--felt)" />
      {Array.from({ length: 10 }, (_, i) => (
        <rect key={i} x={i * 12 + 0.5} y={y + h - 12} width={11} height={12} rx={1.5} fill="#fffdf9" />
      ))}
    </g>
  );
  const staff = (y: number, h: number) => {
    const gap = Math.min(7, h / 7);
    const top = y + (h - gap * 4) / 2;
    return (
      <g>
        <rect x={0} y={y} width={120} height={h} fill="#fffdf9" />
        {Array.from({ length: 5 }, (_, i) => (
          <line key={i} x1={8} x2={112} y1={top + i * gap} y2={top + i * gap} stroke="var(--ink-3)" strokeWidth={1} />
        ))}
        <line x1={62} x2={62} y1={top} y2={top + gap * 4} stroke="var(--ink-3)" />
        {[
          [24, 3],
          [38, 2],
          [52, 1.5],
          [76, 2.5],
          [92, 1],
        ].map(([x, l], i) => (
          <g key={i}>
            <ellipse cx={x} cy={top + l * gap} rx={4.6} ry={3.4} fill="var(--ink)" transform={`rotate(-20 ${x} ${top + l * gap})`} />
            <line x1={x + 4.2} x2={x + 4.2} y1={top + l * gap} y2={top + l * gap - gap * 3.2} stroke="var(--ink)" strokeWidth={1.4} />
          </g>
        ))}
        <rect x={20} y={y + 2} width={22} height={h - 4} fill="var(--brass)" opacity={0.14} />
      </g>
    );
  };
  return (
    <svg viewBox="0 0 120 80" className="dp-view-art" aria-hidden="true">
      <defs>
        <clipPath id={`va-${view}`}>
          <rect x={0} y={0} width={120} height={80} rx={10} />
        </clipPath>
      </defs>
      <g clipPath={`url(#va-${view})`}>
        {view === 'waterfall' && waterfall(0, 80)}
        {view === 'staff' && staff(0, 80)}
        {view === 'split' && (
          <>
            {staff(0, 34)}
            {waterfall(34, 46)}
          </>
        )}
      </g>
    </svg>
  );
}

function OptionCard({ on, onClick, art, title, hint }: { on: boolean; onClick: () => void; art: ReactNode; title: string; hint: string }) {
  return (
    <button type="button" className={`dp-opt ${on ? 'on' : ''}`} aria-pressed={on} onClick={onClick}>
      <span className="dp-opt-art">
        {art}
        {on && (
          <span className="dp-opt-check" aria-hidden="true">
            <Check size={14} strokeWidth={3} />
          </span>
        )}
      </span>
      <span className="dp-opt-title">{title}</span>
      <span className="dp-opt-hint">{hint}</span>
    </button>
  );
}

export function DisplaySection({ headingId }: { headingId: string }) {
  const t = useStrings(S);
  const s = useAppStore((st) => st.settings);
  const preset = presetOf(s);

  return (
    <div className="st-section">
      <SectionHead id={headingId} title={t('dispTitle')} sub={t('dispSub')} />

      <Group
        title={t('namesTitle')}
        aside={
          <Segmented<NoteNameStyle>
            value={s.noteNames}
            onChange={(v) => updateSettings({ noteNames: v })}
            options={[
              { value: 'none', label: t('namesNone') },
              { value: 'letters', label: t('namesLetters') },
              { value: 'solfege', label: t('namesSolfege') },
            ]}
          />
        }
      >
        <div className="dp-preview-wrap">
          <span className="dp-preview-tag">{t('previewLabel')}</span>
          <NotesPreview
            style={s.noteNames}
            fingers={s.showFingers}
            keyLabels={s.keyboardLabels}
            left={s.leftHandColor}
            right={s.rightHandColor}
            label={t('previewLabel')}
          />
        </div>
        <Row
          icon={<Hash size={20} />}
          label={t('fingers')}
          hint={t('fingersHint')}
          control={<Toggle checked={s.showFingers} label={t('fingers')} onChange={(v) => updateSettings({ showFingers: v })} />}
        />
        <Row
          icon={<Type size={20} />}
          label={t('keyLabels')}
          hint={t('keyLabelsHint')}
          control={<Toggle checked={s.keyboardLabels} label={t('keyLabels')} onChange={(v) => updateSettings({ keyboardLabels: v })} />}
        />
      </Group>

      <Group title={t('viewTitle')}>
        <div className="dp-opts three">
          {(
            [
              ['waterfall', t('viewWaterfall'), t('viewWaterfallHint')],
              ['staff', t('viewStaff'), t('viewStaffHint')],
              ['split', t('viewSplit'), t('viewSplitHint')],
            ] as const
          ).map(([v, title, hint]) => (
            <OptionCard key={v} on={s.defaultView === v} onClick={() => updateSettings({ defaultView: v })} art={<ViewArt view={v} />} title={title} hint={hint} />
          ))}
        </div>
      </Group>

      <Group title={t('colorsTitle')}>
        <div className="dp-opts two">
          {(
            [
              ['standard', t('colorsDefault'), t('colorsDefaultHint')],
              ['colorblind', t('colorsCb'), t('colorsCbHint')],
            ] as const
          ).map(([k, title, hint]) => {
            const c = HAND_PRESETS[k];
            return (
              <OptionCard
                key={k}
                on={preset === k}
                onClick={() => updateSettings({ leftHandColor: c.left, rightHandColor: c.right })}
                title={title}
                hint={hint}
                art={
                  <span className="dp-swatches">
                    <span className="dp-swatch" style={{ background: c.left }}>
                      <span>L</span>
                      <span className="st-vh">{t('handLeft')}</span>
                    </span>
                    <span className="dp-swatch" style={{ background: c.right }}>
                      <span>R</span>
                      <span className="st-vh">{t('handRight')}</span>
                    </span>
                  </span>
                }
              />
            );
          })}
        </div>
      </Group>

      <Group>
        <Row
          icon={<Sparkles size={20} />}
          label={t('motion')}
          hint={t('motionHint')}
          control={<Toggle checked={s.reduceMotion} label={t('motion')} onChange={(v) => updateSettings({ reduceMotion: v })} />}
        />
      </Group>
    </div>
  );
}
