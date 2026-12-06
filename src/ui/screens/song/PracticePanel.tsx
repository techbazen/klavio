import { Check, Gauge, GraduationCap, Headphones, Info, Minus, Play, Plus, Repeat, Trophy } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import type { HandsSel, Section, Song, SongProgress } from '../../../core/types';
import { Segmented, Stars, Toggle } from '../../components/common';
import {
  bestStarsForCard,
  cardModeKey,
  clampSpeed,
  handsLong,
  initialBpm,
  sectionLabel,
  type Arrangement,
  type CardMode,
  type PathStep,
  type Prefs,
} from './helpers';
import { SectionTimeline } from './SectionTimeline';
import type { SongStrings, StrKey } from './strings';

interface Props {
  song: Song;
  path: PathStep[];
  progress: SongProgress | undefined;
  prefs: Prefs;
  onPrefs: (p: Partial<Prefs>) => void;
  section: Section | null;
  onSection: (s: Section | null) => void;
  onStart: () => void;
  t: SongStrings;
}

const MODE_META: Record<CardMode, { icon: (size: number) => ReactNode; desc: StrKey; start: StrKey }> = {
  learn: { icon: (s) => <GraduationCap size={s} aria-hidden="true" />, desc: 'learnDesc', start: 'startLearn' },
  play: { icon: (s) => <Gauge size={s} aria-hidden="true" />, desc: 'playDesc', start: 'startPlay' },
  perform: { icon: (s) => <Trophy size={s} aria-hidden="true" />, desc: 'performDesc', start: 'startPerform' },
  listen: { icon: (s) => <Headphones size={s} aria-hidden="true" />, desc: 'listenDesc', start: 'startListen' },
};

const PRESETS = [0.5, 0.75, 1];

function HandDots({ hands }: { hands: HandsSel }) {
  return (
    <span className="sd-hand-dots" aria-hidden="true">
      {hands !== 'R' && <span className="sd-dot left" />}
      {hands !== 'L' && <span className="sd-dot right" />}
    </span>
  );
}

export function PracticePanel({ song, path, progress, prefs, onPrefs, section, onSection, onStart, t }: Props) {
  const mode = prefs.mode;
  const perform = mode === 'perform';
  const listen = mode === 'listen';
  const hands: HandsSel = perform || listen ? 'both' : prefs.hands;
  const speed = perform ? 1 : prefs.speed;
  const pct = Math.round(speed * 100);
  const bpm = Math.round(initialBpm(song) * speed);
  const autoplayAvailable = !perform && !listen && hands !== 'both';
  const scopeSection = perform ? null : section;

  const arrCaption: Record<Arrangement, StrKey> = { easy: 'arrEasyCap', medium: 'arrMediumCap', full: 'arrFullCap' };
  const arrLabel: Record<Arrangement, StrKey> = { easy: 'arrEasy', medium: 'arrMedium', full: 'arrFull' };

  const card = (m: CardMode) => {
    const meta = MODE_META[m];
    const selected = m === mode;
    const best = bestStarsForCard(m, path, song, progress);
    return (
      <button
        key={m}
        type="button"
        className={`sd-mode mode-${m} ${selected ? 'sel' : ''}`}
        aria-pressed={selected}
        onClick={() => onPrefs({ mode: m })}
      >
        <span className="sd-mode-art">
          <span className="sd-mode-icon">{meta.icon(m === 'listen' ? 26 : 32)}</span>
        </span>
        <span className="sd-mode-body">
          <span className="sd-mode-name">{t(cardModeKey(m))}</span>
          <span className="sd-mode-desc">{t(meta.desc)}</span>
          {m !== 'listen' && (
            <span className="sd-mode-best">
              {best > 0 ? (
                <>
                  <Stars value={best} size={16} />
                  <span className="sd-sr">
                    {t('best')}: {t('starsOf', { n: best })}
                  </span>
                </>
              ) : (
                <span className="sd-mode-none">{t('notTried')}</span>
              )}
            </span>
          )}
        </span>
        {selected && (
          <span className="sd-mode-check" aria-hidden="true">
            <Check size={16} strokeWidth={3} />
          </span>
        )}
      </button>
    );
  };

  const scopeText = scopeSection ? t('scopePart', { name: sectionLabel(song, scopeSection.id, t).title }) : t('scopeWhole');
  const summary = listen
    ? [scopeText, `${pct}%`, t(arrLabel[prefs.arrangement])]
    : [scopeText, t(handsLong(hands)), `${pct}%`, t(arrLabel[prefs.arrangement])];

  return (
    <section className="sd-practice" aria-labelledby="sd-modes-title">
      <div className="sd-section-head">
        <h2 id="sd-modes-title">{t('modesTitle')}</h2>
        <p className="muted">{t('modesSub')}</p>
      </div>

      <div className="sd-modes" role="group" aria-labelledby="sd-modes-title">
        {card('learn')}
        {card('play')}
        {card('perform')}
        {card('listen')}
      </div>

      <div className="card sd-options">
        <fieldset className="sd-fieldset" disabled={perform}>
          <SectionTimeline song={song} path={path} progress={progress} selectedId={scopeSection?.id ?? null} onSelect={onSection} t={t} />
        </fieldset>

        <div className="divider" />

        <div className="sd-opt-grid">
          <fieldset className="sd-fieldset sd-opt" disabled={perform || listen}>
            <legend className="sd-opt-label">{t('hands')}</legend>
            <Segmented<HandsSel>
              value={hands}
              onChange={(v) => onPrefs({ hands: v })}
              options={[
                { value: 'L', label: <><HandDots hands="L" />{t('left')}</> },
                { value: 'both', label: <><HandDots hands="both" />{t('both')}</> },
                { value: 'R', label: <><HandDots hands="R" />{t('right')}</> },
              ]}
            />
          </fieldset>

          <fieldset className="sd-fieldset sd-opt" disabled={perform}>
            <legend className="sd-opt-label sd-opt-label-row">
              <span>{t('tempo')}</span>
              <span className="sd-tempo-value num">{t('tempoValue', { p: pct, bpm })}</span>
            </legend>
            <div className="sd-tempo-row">
              <button
                type="button"
                className="icon-btn"
                aria-label={t('slower')}
                title={t('slower')}
                onClick={() => onPrefs({ speed: clampSpeed(prefs.speed - 0.05) })}
                disabled={speed <= 0.25}
              >
                <Minus size={20} aria-hidden="true" />
              </button>
              <input
                type="range"
                min={25}
                max={150}
                step={5}
                value={pct}
                aria-label={t('tempoAria')}
                aria-valuetext={`${pct}%`}
                onChange={(e) => onPrefs({ speed: clampSpeed(Number(e.target.value) / 100) })}
                className="sd-range"
                style={{ '--fill': `${((pct - 25) / 125) * 100}%` } as CSSProperties}
              />
              <button
                type="button"
                className="icon-btn"
                aria-label={t('faster')}
                title={t('faster')}
                onClick={() => onPrefs({ speed: clampSpeed(prefs.speed + 0.05) })}
                disabled={speed >= 1.5}
              >
                <Plus size={20} aria-hidden="true" />
              </button>
            </div>
            <div className="sd-presets">
              {PRESETS.map((p) => (
                <button key={p} type="button" className="chip" aria-pressed={Math.abs(speed - p) < 0.001} onClick={() => onPrefs({ speed: p })}>
                  {Math.round(p * 100)}%
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset className="sd-fieldset sd-opt">
            <legend className="sd-opt-label">{t('arrangement')}</legend>
            <Segmented<Arrangement>
              value={prefs.arrangement}
              onChange={(v) => onPrefs({ arrangement: v })}
              options={[
                { value: 'easy', label: t('arrEasy') },
                { value: 'medium', label: t('arrMedium') },
                { value: 'full', label: t('arrFull') },
              ]}
            />
            <p className="sd-caption">{t(arrCaption[prefs.arrangement])}</p>
          </fieldset>

          <div className="sd-opt sd-toggles">
            <div className="sd-toggle-row">
              <div className="col" style={{ gap: 0 }}>
                <span className="sd-toggle-title">{t('metronome')}</span>
                <span className="sd-caption">{t('metronomeCap')}</span>
              </div>
              <Toggle checked={prefs.metronome} onChange={(v) => onPrefs({ metronome: v })} label={t('metronome')} />
            </div>
            <fieldset className="sd-fieldset sd-toggle-row" disabled={!autoplayAvailable}>
              <div className="col" style={{ gap: 0 }}>
                <span className="sd-toggle-title">{t('autoplay')}</span>
                <span className="sd-caption">{autoplayAvailable || perform || listen ? t('autoplayCap') : t('autoplayBothCap')}</span>
              </div>
              <Toggle
                checked={autoplayAvailable && prefs.autoplayOtherHand}
                onChange={(v) => onPrefs({ autoplayOtherHand: v })}
                label={t('autoplay')}
              />
            </fieldset>
          </div>
        </div>

        {(perform || listen) && (
          <p className="sd-note">
            <Info size={18} aria-hidden="true" />
            {perform ? t('performLocked') : t('listenNote')}
          </p>
        )}

        <div className="sd-start-bar">
          <div className="sd-start-summary">
            <span className={`sd-start-icon mode-${mode}`} aria-hidden="true">
              {scopeSection ? <Repeat size={20} /> : MODE_META[mode].icon(20)}
            </span>
            <span className="col" style={{ gap: 0 }}>
              <strong>{t(cardModeKey(mode))}</strong>
              <span className="small muted">
                {!listen && !perform && <HandDots hands={hands} />}
                {summary.join(' · ')}
              </span>
            </span>
          </div>
          <button type="button" className="btn primary big sd-start" onClick={onStart}>
            {mode === 'listen' ? <Headphones size={22} aria-hidden="true" /> : <Play size={22} fill="currentColor" aria-hidden="true" />}
            {t(MODE_META[mode].start)}
          </button>
        </div>
      </div>
    </section>
  );
}
