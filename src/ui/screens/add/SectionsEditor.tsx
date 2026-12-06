import { ArrowLeftToLine, ArrowRightToLine, RotateCcw, Scissors } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { Section, Song } from '../../../core/types';
import { Stepper } from './controls';
import {
  barsOf,
  mergeSection,
  renameSection,
  renumberAutoNames,
  sameSections,
  sectionBarRange,
  splitSectionAt,
  uniqueSectionName,
} from './songTools';
import type { AddKey, Tr } from './strings';

const PRESETS: AddKey[] = ['pIntro', 'pVerse', 'pChorus', 'pBridge', 'pOutro'];

/** Visual timeline of the learning sections with rename / split / merge for the selected one. */
export function SectionsEditor({
  t,
  song,
  sections,
  original,
  selectedId,
  onSelect,
  onChange,
}: {
  t: Tr;
  song: Song;
  sections: Section[];
  original: Section[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onChange: (next: Section[]) => void;
}) {
  const bars = useMemo(() => barsOf(song), [song]);
  const total = Math.max(1e-6, song.lengthBeats);
  const selIdx = Math.max(0, sections.findIndex((s) => s.id === selectedId));
  const sel = sections[selIdx];
  const range = sel ? sectionBarRange(bars, sel) : { first: 1, last: 1 };
  const canSplit = range.last > range.first;
  const [splitBar, setSplitBar] = useState(range.first + 1);

  // Keep the split bar inside the selected section (default: its middle bar).
  useEffect(() => {
    setSplitBar(Math.max(range.first + 1, Math.min(range.last, Math.round((range.first + range.last + 1) / 2))));
  }, [sel?.id, range.first, range.last]);

  if (!sel) return null;

  const doSplit = () => {
    const bar = bars[splitBar - 1];
    if (!bar) return;
    const name = uniqueSectionName(sections, `${t('pPart')} ${sections.length + 1}`);
    onChange(renumberAutoNames(splitSectionAt(sections, sel.id, bar.startBeat, name), t('pPart')));
  };

  return (
    <div className="ar-sections">
      <div className="ar-timeline" role="listbox" aria-label={t('secSections')}>
        {sections.map((s, i) => {
          const r = sectionBarRange(bars, s);
          const pct = ((s.endBeat - s.startBeat) / total) * 100;
          return (
            <button
              key={s.id}
              type="button"
              role="option"
              aria-selected={s.id === sel.id}
              className={`ar-tl-block ${i % 2 ? 'alt' : ''}`}
              style={{ flexGrow: Math.max(0.001, pct), flexBasis: 0 }}
              onClick={() => onSelect(s.id)}
            >
              <span className="ar-tl-name">{s.name || t('pPart')}</span>
              <span className="ar-tl-bars num">{r.first === r.last ? t('sectionBar', { a: r.first }) : t('sectionBars', { a: r.first, b: r.last })}</span>
            </button>
          );
        })}
      </div>

      <div className="ar-sec-panel">
        <div className="field">
          <label htmlFor="ar-sec-name">{t('sectionName')}</label>
          <input
            id="ar-sec-name"
            className="input"
            value={sel.name}
            maxLength={40}
            onChange={(e) => onChange(renameSection(sections, sel.id, e.target.value))}
          />
        </div>
        <div className="chips ar-sec-presets">
          {PRESETS.map((k) => {
            const base = t(k);
            const name = uniqueSectionName(sections, base, sel.id);
            const active = sel.name === name || sel.name === base;
            return (
              <button key={k} type="button" className="chip" aria-pressed={active} onClick={() => onChange(renameSection(sections, sel.id, name))}>
                {base}
              </button>
            );
          })}
        </div>

        <div className="ar-sec-tools">
          <div className="ar-sec-split">
            <span className="ar-label">{t('splitAtBar')}</span>
            {canSplit ? (
              <div className="row wrap" style={{ gap: 10 }}>
                <Stepper
                  value={splitBar}
                  display={splitBar}
                  onDec={() => setSplitBar((v) => Math.max(range.first + 1, v - 1))}
                  onInc={() => setSplitBar((v) => Math.min(range.last, v + 1))}
                  canDec={splitBar > range.first + 1}
                  canInc={splitBar < range.last}
                  decLabel={t('barEarlier')}
                  incLabel={t('barLater')}
                />
                <button type="button" className="btn" onClick={doSplit}>
                  <Scissors size={18} aria-hidden="true" />
                  {t('splitBtn')}
                </button>
              </div>
            ) : (
              <p className="muted small">{t('cannotSplit')}</p>
            )}
          </div>
          <div className="ar-sec-split">
            <span className="ar-label" id="ar-sec-merge-label">
              {t('mergeLabel')}
            </span>
            <div className="ar-sec-merge" role="group" aria-labelledby="ar-sec-merge-label">
              <button
                type="button"
                className="btn"
                aria-label={t('mergePrev')}
                disabled={selIdx === 0}
                onClick={() => {
                  const prevId = sections[selIdx - 1]?.id;
                  onChange(renumberAutoNames(mergeSection(sections, sel.id, 'prev'), t('pPart')));
                  if (prevId) onSelect(prevId);
                }}
              >
                <ArrowLeftToLine size={18} aria-hidden="true" />
                {t('mergePrevShort')}
              </button>
              <button
                type="button"
                className="btn"
                aria-label={t('mergeNext')}
                disabled={selIdx >= sections.length - 1}
                onClick={() => onChange(renumberAutoNames(mergeSection(sections, sel.id, 'next'), t('pPart')))}
              >
                {t('mergeNextShort')}
                <ArrowRightToLine size={18} aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        {!sameSections(sections, original) && (
          <button type="button" className="btn ghost sm ar-reset" onClick={() => onChange(original.map((s) => ({ ...s })))}>
            <RotateCcw size={16} aria-hidden="true" />
            {t('sectionsReset')}
          </button>
        )}
      </div>
    </div>
  );
}
