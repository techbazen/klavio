import { ChevronLeft, Clock, Gauge, Hash, KeyRound, Loader2, Minus, Music2, Play, Plus, RotateCcw, Signal, Square } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Song } from '../../../core/types';
import { DifficultyDots, Segmented, formatDuration } from '../../components/common';
import type { PlayerState } from './previewPlayer';
import { initialBpm, keyName, levelKey, noteRange, prettyNote, songSeconds, timeSigText, type HandMode } from './songTools';
import type { Tr } from './strings';

export function BackButton({ t, onClick, disabled }: { t: Tr; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="btn ghost sm ar-back" onClick={onClick} disabled={disabled}>
      <ChevronLeft size={20} aria-hidden="true" />
      {t('back')}
    </button>
  );
}

/** Small labelled block used by every settings card. */
export function Field({ label, htmlFor, children, aside }: { label: string; htmlFor?: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="field ar-field">
      <div className="ar-field-head">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : <span className="ar-label">{label}</span>}
        {aside}
      </div>
      {children}
    </div>
  );
}

export function PlayButton({ state, onToggle, t, disabled, dark }: { state: PlayerState; onToggle: () => void; t: Tr; disabled?: boolean; dark?: boolean }) {
  return (
    <button
      type="button"
      className={`btn ${dark ? 'dark' : ''} ar-play`}
      onClick={onToggle}
      disabled={disabled}
      aria-pressed={state !== 'idle'}
    >
      {state === 'loading' ? (
        <Loader2 size={20} className="ar-spin" aria-hidden="true" />
      ) : state === 'playing' ? (
        <Square size={18} fill="currentColor" aria-hidden="true" />
      ) : (
        <Play size={20} fill="currentColor" aria-hidden="true" />
      )}
      {state === 'loading' ? t('loadingSound') : state === 'playing' ? t('stop') : t('listen')}
    </button>
  );
}

/** Split point slider C3..C5 with the note name. */
export function SplitSlider({ value, onChange, t, id }: { value: number; onChange: (v: number) => void; t: Tr; id: string }) {
  const name = prettyNote(value);
  return (
    <Field
      label={t('splitPoint')}
      htmlFor={id}
      aside={
        <span className="ar-pill brass num">
          {name}
          {value === 60 ? ` · ${t('middleC')}` : ''}
        </span>
      }
    >
      <input
        id={id}
        type="range"
        min={48}
        max={72}
        step={1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-valuetext={name}
        className="ar-range"
      />
      <div className="ar-range-scale" aria-hidden="true">
        <span>C3</span>
        <span>C4</span>
        <span>C5</span>
      </div>
      <p className="ar-caption">{t('splitCaption', { note: name })}</p>
    </Field>
  );
}

export function Stepper({
  value,
  display,
  onDec,
  onInc,
  decLabel,
  incLabel,
  canDec = true,
  canInc = true,
}: {
  value: number;
  display: ReactNode;
  onDec: () => void;
  onInc: () => void;
  decLabel: string;
  incLabel: string;
  canDec?: boolean;
  canInc?: boolean;
}) {
  return (
    <div className="ar-stepper" data-value={value}>
      <button type="button" className="icon-btn" onClick={onDec} disabled={!canDec} aria-label={decLabel}>
        <Minus size={22} aria-hidden="true" />
      </button>
      <output className="ar-stepper-value num" aria-live="polite">
        {display}
      </output>
      <button type="button" className="icon-btn" onClick={onInc} disabled={!canInc} aria-label={incLabel}>
        <Plus size={22} aria-hidden="true" />
      </button>
    </div>
  );
}

/** -6..+6 semitones with the resulting key. */
export function TransposeControl({ value, onChange, song, t }: { value: number; onChange: (v: number) => void; song: Song | null; t: Tr }) {
  const caption =
    value === 0 ? t('transposeNone') : t('transposeSome', { n: Math.abs(value), dir: value > 0 ? t('dirUp') : t('dirDown') });
  return (
    <Field
      label={t('transpose')}
      aside={
        value !== 0 ? (
          <button type="button" className="btn ghost sm ar-reset" onClick={() => onChange(0)}>
            <RotateCcw size={16} aria-hidden="true" />
            {t('reset')}
          </button>
        ) : undefined
      }
    >
      <div className="ar-inline">
        <Stepper
          value={value}
          display={value > 0 ? `+${value}` : String(value)}
          onDec={() => onChange(Math.max(-6, value - 1))}
          onInc={() => onChange(Math.min(6, value + 1))}
          canDec={value > -6}
          canInc={value < 6}
          decLabel={t('transposeDown')}
          incLabel={t('transposeUp')}
        />
        <div className="ar-inline-text">
          <span>{caption}</span>
          {song && <span className="muted small">{t('transposeKey', { key: keyName(song, t) })}</span>}
        </div>
      </div>
    </Field>
  );
}

export function HandModePicker({
  value,
  onChange,
  keepLabel,
  t,
  bare,
}: {
  value: HandMode;
  onChange: (v: HandMode) => void;
  keepLabel: string;
  t: Tr;
  /** Without its own label (the card heading already says "Handen"). */
  bare?: boolean;
}) {
  const caption = value === 'split' ? t('handsCapSplit') : value === 'swap' ? t('handsCapSwap') : t('handsCapKeep');
  const body = (
    <>
      <div className="ar-seg-wrap">
        <Segmented<HandMode>
          value={value}
          onChange={onChange}
          options={[
            { value: 'keep', label: keepLabel },
            { value: 'split', label: t('handsSplit') },
            { value: 'swap', label: t('handsSwap') },
          ]}
        />
      </div>
      <p className="ar-caption">{caption}</p>
    </>
  );
  if (bare) return <div className="field ar-field">{body}</div>;
  return <Field label={t('hands')}>{body}</Field>;
}

/** Key / tempo / time / level / length / notes / range as friendly fact chips. */
export function SongFacts({ song, t, compact }: { song: Song; t: Tr; compact?: boolean }) {
  const range = noteRange(song.notes);
  const items: { icon: ReactNode; label: string; value: ReactNode }[] = [
    { icon: <KeyRound size={16} />, label: t('factKey'), value: keyName(song, t) },
    { icon: <Gauge size={16} />, label: t('factTempo'), value: t('bpm', { n: initialBpm(song) }) },
    { icon: <Hash size={16} />, label: t('factTime'), value: timeSigText(song) },
    {
      icon: <Signal size={16} />,
      label: t('factLevel'),
      value: (
        <span className="ar-level">
          <DifficultyDots value={song.difficulty} />
          {t(levelKey(song.difficulty))}
        </span>
      ),
    },
    { icon: <Clock size={16} />, label: t('factLength'), value: formatDuration(songSeconds(song)) },
    { icon: <Music2 size={16} />, label: t('factNotes'), value: String(song.notes.length) },
  ];
  if (range && !compact) items.push({ icon: <Music2 size={16} />, label: t('factRange'), value: `${prettyNote(range.lo)}–${prettyNote(range.hi)}` });
  return (
    <dl className={`ar-facts ${compact ? 'compact' : ''}`}>
      {items.map((it) => (
        <div key={it.label} className="ar-fact">
          <dt>
            <span aria-hidden="true">{it.icon}</span>
            {it.label}
          </dt>
          <dd className="num">{it.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Coloured counts of notes per hand. */
export function HandBadges({ notes, t }: { notes: readonly { hand: 'L' | 'R' }[]; t: Tr }) {
  let L = 0;
  let R = 0;
  for (const n of notes) {
    if (n.hand === 'L') L++;
    else R++;
  }
  return (
    <span className="ar-hand-badges">
      <span className="badge left">
        <span className="ar-dot left" aria-hidden="true" />
        {t('leftHand')} · <span className="num">{L}</span>
      </span>
      <span className="badge right">
        <span className="ar-dot right" aria-hidden="true" />
        {t('rightHand')} · <span className="num">{R}</span>
      </span>
    </span>
  );
}

/** Scroll whatever container holds `el` (and the window) back to the top, e.g. after a step change. */
export function scrollPageTop(el: HTMLElement | null) {
  for (let n = el?.parentElement ?? null; n; n = n.parentElement) {
    if (n.scrollTop > 0) n.scrollTop = 0;
  }
  if (typeof window !== 'undefined' && window.scrollY > 0) window.scrollTo(0, 0);
}
