import { Repeat, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Section, Song, SongProgress } from '../../../core/types';
import { THEME } from '../../../render/theme';
import { Stars } from '../../components/common';
import { sectionColor, sectionLabel, sectionStars, type PathStep } from './helpers';
import type { SongStrings } from './strings';

const ROLL_H = 92;
const MIN_COL = 76;

interface Props {
  song: Song;
  path: PathStep[];
  progress: SongProgress | undefined;
  selectedId: string | null;
  onSelect: (section: Section | null) => void;
  t: SongStrings;
}

interface Col {
  section: Section;
  x0: number;
  x1: number;
}

/**
 * Column widths proportional to section length, but never narrower than MIN_COL so every
 * section stays a comfortable touch target. When that does not fit, the strip scrolls.
 */
function layoutColumns(sections: Section[], lengthBeats: number, width: number): { cols: Col[]; inner: number } {
  const n = sections.length;
  const inner = Math.max(width, n * MIN_COL);
  const lens = sections.map((s) => Math.max(0.001, s.endBeat - s.startBeat));
  const total = lens.reduce((a, b) => a + b, 0) || lengthBeats || 1;
  const widths = lens.map((l) => (l / total) * inner);
  const fixed = new Array<boolean>(n).fill(false);
  for (let iter = 0; iter < n; iter++) {
    let changed = false;
    let freeLen = 0;
    let used = 0;
    for (let i = 0; i < n; i++) {
      if (!fixed[i] && widths[i] < MIN_COL) {
        fixed[i] = true;
        changed = true;
      }
      if (fixed[i]) used += MIN_COL;
      else freeLen += lens[i];
    }
    if (!changed) break;
    const rest = Math.max(0, inner - used);
    for (let i = 0; i < n; i++) widths[i] = fixed[i] ? MIN_COL : freeLen > 0 ? (lens[i] / freeLen) * rest : MIN_COL;
  }
  const cols: Col[] = [];
  let x = 0;
  for (let i = 0; i < n; i++) {
    cols.push({ section: sections[i], x0: x, x1: x + widths[i] });
    x += widths[i];
  }
  return { cols, inner: Math.max(inner, x) };
}

function beatToX(beat: number, cols: Col[]): number {
  for (const c of cols) {
    const s = c.section;
    if (beat <= s.endBeat || c === cols[cols.length - 1]) {
      const span = Math.max(0.001, s.endBeat - s.startBeat);
      const f = Math.max(0, Math.min(1, (beat - s.startBeat) / span));
      return c.x0 + f * (c.x1 - c.x0);
    }
  }
  return 0;
}

function drawRoll(canvas: HTMLCanvasElement, song: Song, cols: Col[], inner: number) {
  const dpr = Math.min(2.5, window.devicePixelRatio || 1);
  canvas.width = Math.round(inner * dpr);
  canvas.height = Math.round(ROLL_H * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const g = ctx.createLinearGradient(0, 0, 0, ROLL_H);
  g.addColorStop(0, THEME.bgTop);
  g.addColorStop(1, THEME.bgBottom);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, inner, ROLL_H);

  let lo = 127;
  let hi = 0;
  for (const n of song.notes) {
    if (n.midi < lo) lo = n.midi;
    if (n.midi > hi) hi = n.midi;
  }
  if (lo > hi) return;
  lo -= 1;
  hi += 1;
  const top = 14;
  const bottom = ROLL_H - 8;
  const rows = Math.max(14, hi - lo);
  const rowH = (bottom - top) / rows;
  const h = Math.max(2, Math.min(5, rowH * 0.85));

  // section separators
  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  for (const c of cols.slice(1)) ctx.fillRect(Math.round(c.x0), 0, 1, ROLL_H);

  for (const n of song.notes) {
    const x0 = beatToX(n.start, cols);
    const x1 = beatToX(n.start + n.dur, cols);
    const w = Math.max(2, x1 - x0 - 0.6);
    const y = bottom - (n.midi - lo) * rowH - h / 2;
    ctx.fillStyle = n.hand === 'L' ? THEME.left : THEME.right;
    ctx.globalAlpha = 0.55 + 0.45 * Math.max(0, Math.min(1, n.vel || 0.7));
    ctx.fillRect(x0, y, w, h);
  }
  ctx.globalAlpha = 1;
}

export function SectionTimeline({ song, path, progress, selectedId, onSelect, t }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);

  const sections = useMemo<Section[]>(
    () => (song.sections?.length ? song.sections : [{ id: 'all', name: '', startBeat: 0, endBeat: song.lengthBeats || 1 }]),
    [song.sections, song.lengthBeats],
  );
  const interactive = sections.length > 1;
  const hasNotes = song.notes.length > 0;

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasNotes]);

  const { cols, inner } = useMemo(() => layoutColumns(sections, song.lengthBeats, Math.max(1, width)), [sections, song.lengthBeats, width]);

  useEffect(() => {
    if (canvas.current && width > 0) drawRoll(canvas.current, song, cols, inner);
  }, [song, cols, inner, width]);

  const selected = sections.find((s) => s.id === selectedId) ?? null;

  return (
    <section className="sd-timeline" aria-labelledby="sd-tl-title">
      <div className="sd-tl-head">
        <div className="col" style={{ gap: 2 }}>
          <h3 id="sd-tl-title">{t('timelineTitle')}</h3>
          {interactive && <p className="small muted">{t('timelineSub')}</p>}
        </div>
        {selected && (
          <button type="button" className="chip sd-loop-chip" onClick={() => onSelect(null)}>
            <Repeat size={16} aria-hidden="true" />
            {t('scopePart', { name: sectionLabel(song, selected.id, t).title })}
            <X size={16} aria-hidden="true" />
            <span className="sd-sr">{t('scopeClear')}</span>
          </button>
        )}
      </div>

      {!hasNotes ? (
        <p className="small muted">{t('timelineEmpty')}</p>
      ) : (
        <div className="sd-tl-scroll" ref={wrap}>
          <div className="sd-tl-inner" style={{ width: inner }}>
            <canvas ref={canvas} className="sd-tl-canvas" style={{ width: inner, height: ROLL_H }} aria-hidden="true" />
            {cols.map((c, i) => {
              const label = sectionLabel(song, c.section.id, t);
              const stars = sectionStars(progress, c.section.id, path);
              const isSel = c.section.id === selectedId;
              const color = sectionColor(i, song.coverHue ?? 210);
              const name = interactive ? label.title : t('whole');
              const content = (
                <>
                  <span className="sd-tl-block" style={{ height: ROLL_H }}>
                    <span className="sd-tl-stripe" style={{ background: color }} />
                  </span>
                  <span className="sd-tl-label">
                    <span className="sd-tl-name">
                      <span className="sd-tl-dot" style={{ background: color }} aria-hidden="true" />
                      <span className="sd-tl-text">{name}</span>
                    </span>
                    {label.sub && <span className="sd-tl-sub">{label.sub}</span>}
                    <span aria-hidden="true">
                      <Stars value={stars} size={12} />
                    </span>
                  </span>
                </>
              );
              const style = { left: c.x0, width: c.x1 - c.x0 };
              if (!interactive)
                return (
                  <div key={c.section.id} className="sd-tl-col static" style={style}>
                    {content}
                  </div>
                );
              return (
                <button
                  key={c.section.id}
                  type="button"
                  className={`sd-tl-col ${isSel ? 'sel' : ''} ${selectedId && !isSel ? 'dim' : ''}`}
                  style={style}
                  aria-pressed={isSel}
                  aria-label={t('sectionAria', {
                    name: label.sub ? `${label.title} (${label.sub})` : label.title,
                    state: stars > 0 ? t('starsOf', { n: stars }) : t('notPlayed'),
                  })}
                  title={label.sub ?? label.title}
                  onClick={() => onSelect(isSel ? null : c.section)}
                >
                  {content}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
