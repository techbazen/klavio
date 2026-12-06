import { CircleExclamationPoint, Flag, GraduationCap, Headphones, Play, Trophy } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { PracticeMode, Song, SongProgress } from '../../../core/types';
import { effectiveStars } from '../../../practice/path';
import { ProgressRing, Stars } from '../../components/common';
import { handsShort, sectionLabel, stepModeKey, type PathStep } from './helpers';
import type { SongStrings } from './strings';

// Map geometry (CSS px). The map scrolls horizontally, so it works from phones to tablets.
const NODE = 68;
const STEP_X = 112;
const GROUP_GAP = 52;
const PAD_X = 40;
const BASE_Y = 142;
const AMP = 20;
const HEIGHT = 272;
const FRAME_PAD = 34;

interface Props {
  song: Song;
  path: PathStep[];
  progress: SongProgress | undefined;
  nextKey: string | null;
  mastery: number;
  error: boolean;
  lang: 'nl' | 'en';
  reduceMotion: boolean;
  t: SongStrings;
  onStep: (step: PathStep) => void;
}

interface Placed {
  step: PathStep;
  x: number;
  y: number;
  stars: number;
  done: boolean;
  next: boolean;
}

interface Group {
  sectionId: string | null;
  title: string;
  sub: string | null;
  nodes: Placed[];
  x0: number;
  x1: number;
  done: number;
}

function ModeIcon({ mode, size }: { mode: PracticeMode; size: number }) {
  if (mode === 'learn') return <GraduationCap size={size} aria-hidden="true" />;
  if (mode === 'listen') return <Headphones size={size} aria-hidden="true" />;
  return <Play size={size} aria-hidden="true" fill="currentColor" />;
}

function segmentPath(a: { x: number; y: number }, b: { x: number; y: number }): string {
  const mx = (a.x + b.x) / 2;
  return `M ${a.x} ${a.y} C ${mx} ${a.y}, ${mx} ${b.y}, ${b.x} ${b.y}`;
}

export function LearningPath({ song, path, progress, nextKey, mastery, error, lang, reduceMotion, t, onStep }: Props) {
  const scroller = useRef<HTMLDivElement>(null);

  const layout = (() => {
    const groups: Group[] = [];
    let x = PAD_X + FRAME_PAD + NODE / 2;
    let i = 0;
    for (const step of path) {
      const sid = step.sectionId ?? null;
      let g = groups[groups.length - 1];
      if (!g || g.sectionId !== sid) {
        if (g) x += GROUP_GAP;
        const label = sectionLabel(song, sid, t);
        const fallback = lang === 'en' ? step.titleEn : step.title;
        g = {
          sectionId: sid,
          title: label.index < 0 && sid && sid !== 'all' ? fallback.split('·')[0].trim() || fallback : label.title,
          sub: label.sub,
          nodes: [],
          x0: x - NODE / 2 - FRAME_PAD,
          x1: 0,
          done: 0,
        };
        groups.push(g);
      }
      // Same rule as the recommended step and the mastery ring: a harder step that covers this
      // one (e.g. both hands at full speed) also counts for it.
      const stars = effectiveStars(path, step, progress);
      const node: Placed = {
        step,
        x,
        y: BASE_Y + AMP * Math.sin(i * 1.2 + 0.4),
        stars,
        done: stars >= 1,
        next: step.key === nextKey,
      };
      g.nodes.push(node);
      if (node.done) g.done++;
      g.x1 = x + NODE / 2 + FRAME_PAD;
      x += STEP_X;
      i++;
    }
    const finish = { x: x + GROUP_GAP / 2, y: BASE_Y };
    const width = finish.x + NODE / 2 + PAD_X + 20;
    const nodes = groups.flatMap((g) => g.nodes);
    return { groups, nodes, finish, width };
  })();

  const total = path.length;
  const doneCount = layout.nodes.filter((n) => n.done).length;
  const allDone = total > 0 && doneCount === total;

  // Bring the recommended step into view (only when it changes, not on every render).
  // Jump there instantly on first show; glide when it changes later (e.g. after a live sync).
  const nextX = layout.nodes.find((n) => n.next)?.x ?? null;
  const firstScroll = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    if (!el || nextX === null) return;
    const left = Math.max(0, nextX - el.clientWidth / 2);
    const instant = firstScroll.current || reduceMotion;
    firstScroll.current = false;
    if (Math.abs(el.scrollLeft - left) < 4) return;
    if (instant) {
      el.scrollLeft = left;
      return;
    }
    try {
      el.scrollTo({ left, behavior: 'smooth' });
    } catch {
      el.scrollLeft = left;
    }
  }, [nextX, reduceMotion]);

  const points = [...layout.nodes.map((n) => ({ x: n.x, y: n.y })), layout.finish];

  return (
    <section className="card sd-path-card" aria-labelledby="sd-path-title">
      <header className="sd-path-head">
        <div className="col" style={{ gap: 4 }}>
          <h2 id="sd-path-title">{t('pathTitle')}</h2>
          <p className="muted">{t('pathSub')}</p>
        </div>
        {total > 0 && (
          <div className="sd-mastery">
            <ProgressRing value={mastery} size={64} stroke={7} color={allDone ? 'var(--brass)' : 'var(--right-deep)'}>
              {Math.round(mastery * 100)}%
            </ProgressRing>
            <div className="col" style={{ gap: 0 }}>
              <strong className="num">{t('stepsDone', { x: doneCount, y: total })}</strong>
              <span className="small muted">{t('mastery')}</span>
            </div>
          </div>
        )}
      </header>

      {error ? (
        <div className="sd-path-msg">
          <CircleExclamationPoint size={22} aria-hidden="true" />
          <p>{t('pathError')}</p>
        </div>
      ) : total === 0 ? (
        <div className="sd-path-msg">
          <Flag size={22} aria-hidden="true" />
          <p>{t('pathEmpty')}</p>
        </div>
      ) : (
        <div className="sd-map-scroll" ref={scroller}>
          <div className="sd-map" style={{ width: layout.width, height: HEIGHT }}>
            {layout.groups.map((g) => (
              <div
                key={`${g.sectionId ?? 'all'}:${g.x0}`}
                className={`sd-island ${g.sectionId && g.sectionId !== 'all' ? '' : 'whole'}`}
                style={{ left: g.x0, width: g.x1 - g.x0 }}
              >
                <div className="sd-island-head">
                  <span className="sd-island-title">{g.title}</span>
                  {g.sub && <span className="sd-island-sub">{g.sub}</span>}
                  <span className={`sd-island-count num ${g.done === g.nodes.length ? 'full' : ''}`}>
                    {g.done}/{g.nodes.length}
                  </span>
                </div>
              </div>
            ))}

            <svg className="sd-road" width={layout.width} height={HEIGHT} aria-hidden="true">
              {points.slice(1).map((p, idx) => (
                <path key={`b${idx}`} d={segmentPath(points[idx], p)} className="sd-road-base" />
              ))}
              {points.slice(1).map((p, idx) => {
                const from = layout.nodes[idx];
                const to = layout.nodes[idx + 1];
                const travelled = from?.done && (to ? to.done || to.next : allDone);
                return travelled ? <path key={`d${idx}`} d={segmentPath(points[idx], p)} className="sd-road-done" /> : null;
              })}
              {points.slice(1).map((p, idx) => (
                <path key={`m${idx}`} d={segmentPath(points[idx], p)} className="sd-road-mark" />
              ))}
            </svg>

            {layout.nodes.map((n) => {
              const title = lang === 'en' ? n.step.titleEn : n.step.title;
              const state = n.stars > 0 ? t('starsOf', { n: n.stars }) : t('notPlayed');
              const aria = t('stepAria', { title, state: n.next ? `${state}, ${t('isNext')}` : state });
              const speedPct = Math.round(n.step.speed * 100);
              return (
                <div key={n.step.key} className="sd-stop" style={{ left: n.x - STEP_X / 2, top: n.y - NODE / 2, width: STEP_X }}>
                  {n.next && <span className="sd-next-tag">{t('next')}</span>}
                  <button
                    type="button"
                    className={`sd-node hands-${n.step.hands} ${n.done ? 'done' : ''} ${n.next ? 'next' : ''}`}
                    aria-label={aria}
                    title={title}
                    onClick={() => onStep(n.step)}
                  >
                    <ModeIcon mode={n.step.mode} size={28} />
                    <span className="sd-node-hand" aria-hidden="true">
                      {n.step.hands === 'both' ? 'LR' : n.step.hands}
                    </span>
                  </button>
                  <span className="sd-stop-label" aria-hidden="true">
                    <span className="sd-stop-hands">{t(handsShort(n.step.hands))}</span>
                    <span className="sd-stop-mode">
                      {t(stepModeKey(n.step.mode))}
                      {speedPct !== 100 ? ` · ${speedPct}%` : ''}
                    </span>
                  </span>
                  <span className="sd-stop-stars" aria-hidden="true">
                    <Stars value={n.stars} size={14} />
                  </span>
                </div>
              );
            })}

            <div
              className={`sd-finish ${allDone ? 'won' : ''}`}
              style={{ left: layout.finish.x - NODE / 2, top: layout.finish.y - NODE / 2 }}
            >
              <span className="sd-finish-medal">
                <Trophy size={30} aria-hidden="true" />
              </span>
              <span className="sd-finish-label">{allDone ? t('finishDone') : t('finish')}</span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
