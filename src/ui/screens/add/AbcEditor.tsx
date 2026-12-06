import { ArrowRight, BookOpen, CheckCircle2, ChevronDown, Eraser, Loader2, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SongDraft } from '../../../core/contracts';
import type { Song } from '../../../core/types';
import { Modal } from '../../components/common';
import { useLang } from '../../i18n';
import { ABC_CHEATS, ABC_INSERTS, ABC_PRESETS, type AbcPreset } from './abcPresets';
import { PlayButton, SongFacts } from './controls';
import { draftToSong, importErrorText, parseAbcText } from './importApi';
import { PianoRoll } from './PianoRoll';
import { usePreviewPlayer } from './previewPlayer';
import type { Tr } from './strings';

const STORAGE_KEY = 'klavio.abcDraft.v1';
const PARSE_DELAY_MS = 220;

function loadText(): string {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v !== null) return v;
  } catch {
    /* storage unavailable */
  }
  return ABC_PRESETS[0].text;
}

function storeText(v: string) {
  try {
    localStorage.setItem(STORAGE_KEY, v);
  } catch {
    /* storage full or unavailable: the text stays in memory */
  }
}

type Parse =
  | { kind: 'empty' }
  | { kind: 'ok'; draft: SongDraft; song: Song }
  | { kind: 'error'; error: unknown };

function parse(text: string): Parse {
  if (!/[A-Ga-g]/.test(text.replace(/^[A-Za-z]:.*$/gm, ''))) return { kind: 'empty' };
  try {
    const draft = parseAbcText(text);
    return { kind: 'ok', draft, song: draftToSong(draft, 'abc-preview') };
  } catch (error) {
    return { kind: 'error', error };
  }
}

/** ABC text editor with presets, quick-insert keys, cheat sheet and a live piano-roll preview. */
export function AbcEditor({ t, onBack, onContinue }: { t: Tr; onBack: () => void; onContinue: (draft: SongDraft) => void }) {
  const lang = useLang();
  const [text, setText] = useState<string>(loadText);
  const [result, setResult] = useState<Parse>(() => parse(text));
  const [lastGood, setLastGood] = useState<Song | null>(() => {
    const r = parse(text);
    return r.kind === 'ok' ? r.song : null;
  });
  const [parsing, setParsing] = useState(false);
  const [cheatOpen, setCheatOpen] = useState(() => typeof window !== 'undefined' && window.innerWidth >= 1100);
  const [confirm, setConfirm] = useState<AbcPreset | 'clear' | null>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);

  // Debounced parse + persist (never lose typed work)
  useEffect(() => {
    setParsing(true);
    const id = setTimeout(() => {
      const r = parse(text);
      setResult(r);
      if (r.kind === 'ok') setLastGood(r.song);
      else if (r.kind === 'empty') setLastGood(null);
      setParsing(false);
      storeText(text);
    }, PARSE_DELAY_MS);
    return () => clearTimeout(id);
  }, [text]);

  const preview = usePreviewPlayer(lastGood);
  const okNow = result.kind === 'ok' && !parsing;
  const activePreset = useMemo(() => ABC_PRESETS.find((p) => p.text.trim() === text.trim())?.id ?? null, [text]);

  /** Typed work that is not just an unchanged example (replacing it needs a confirmation). */
  const ownWork = () => !!text.trim() && !ABC_PRESETS.some((x) => x.text.trim() === text.trim());
  const choosePreset = (p: AbcPreset) => {
    if (ownWork()) setConfirm(p);
    else applyPreset(p);
  };
  const clear = () => {
    if (ownWork()) setConfirm('clear');
    else applyClear();
  };
  const applyClear = () => {
    setText('');
    setConfirm(null);
    requestAnimationFrame(() => areaRef.current?.focus());
  };
  const applyPreset = (p: AbcPreset) => {
    setText(p.text);
    setConfirm(null);
    requestAnimationFrame(() => {
      const el = areaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(p.text.length, p.text.length);
    });
  };

  const insert = (snippet: string) => {
    const el = areaRef.current;
    if (!el) {
      setText((v) => v + snippet);
      return;
    }
    const a = el.selectionStart ?? text.length;
    const b = el.selectionEnd ?? text.length;
    const next = text.slice(0, a) + snippet + text.slice(b);
    setText(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(a + snippet.length, a + snippet.length);
    });
  };

  const status =
    parsing ? (
      <span className="ar-abc-status busy">
        <Loader2 size={18} className="ar-spin" aria-hidden="true" />
        {t('abcParsing')}
      </span>
    ) : result.kind === 'ok' ? (
      <span className="ar-abc-status ok">
        <CheckCircle2 size={18} aria-hidden="true" />
        {t('abcOk', { n: result.song.notes.length })}
      </span>
    ) : result.kind === 'error' ? (
      <span className="ar-abc-status err">
        <TriangleAlert size={18} aria-hidden="true" />
        <span>
          {t('abcErr', { msg: importErrorText(result.error, lang, t('errGeneric')) })}
          {lastGood && <span className="ar-abc-sub">{t('abcLastGood')}</span>}
        </span>
      </span>
    ) : (
      <span className="ar-abc-status">{t('abcEmpty')}</span>
    );

  return (
    <div className="ar-abc">
      <div className="ar-abc-grid">
        <section className="card ar-abc-editor" aria-labelledby="ar-abc-label">
          <div className="ar-abc-presets">
            <div className="ar-abc-presets-head">
              <span className="ar-label">{t('abcExamples')}</span>
              <button type="button" className="btn ghost sm" onClick={clear} disabled={!text}>
                <Eraser size={16} aria-hidden="true" />
                {t('abcClear')}
              </button>
            </div>
            <div className="chips">
              {ABC_PRESETS.map((p) => (
                <button key={p.id} type="button" className="chip" aria-pressed={activePreset === p.id} onClick={() => choosePreset(p)}>
                  {t(p.label)}
                </button>
              ))}
            </div>
          </div>
          <label id="ar-abc-label" htmlFor="ar-abc-text" className="ar-sr">
            {t('abcTextarea')}
          </label>
          <div className="ar-abc-inserts" role="toolbar" aria-label={t('abcTextarea')}>
            {ABC_INSERTS.map((s) => (
              <button key={s} type="button" className="ar-insert" onClick={() => insert(s)} aria-label={s}>
                {s}
              </button>
            ))}
          </div>
          <textarea
            id="ar-abc-text"
            ref={areaRef}
            className="input ar-abc-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            aria-invalid={result.kind === 'error'}
            aria-describedby="ar-abc-status"
          />
          <div id="ar-abc-status" role="status" aria-live="polite" className="ar-abc-status-row">
            {status}
          </div>
        </section>

        <div className="ar-side">
          <section className={`card ar-abc-preview ${result.kind === 'error' ? 'stale' : ''}`} aria-label={t('previewTitle')}>
            <PianoRoll
              notes={lastGood?.notes ?? []}
              lengthBeats={lastGood?.lengthBeats ?? 0}
              timeSigs={lastGood?.timeSigs}
              player={preview.player}
              onSeek={preview.seek}
              height={210}
              label={t('rollLabel')}
              emptyText={t('rollEmpty')}
            />
            <div className="ar-roll-bar">
              <PlayButton t={t} state={preview.state} onToggle={preview.toggle} disabled={!lastGood || !lastGood.notes.length} />
            </div>
            {lastGood && <SongFacts song={lastGood} t={t} compact />}
          </section>

          <section className="card ar-cheat">
            <button type="button" className="ar-cheat-head" aria-expanded={cheatOpen} aria-controls="ar-cheat-body" onClick={() => setCheatOpen((v) => !v)}>
              <BookOpen size={20} aria-hidden="true" />
              <h3>{t('cheatTitle')}</h3>
              <ChevronDown size={20} className="ar-chev" aria-hidden="true" />
            </button>
            {cheatOpen && (
              <dl id="ar-cheat-body" className="ar-cheat-list">
                {ABC_CHEATS.map((c) => (
                  <div key={c.code} className="ar-cheat-row">
                    <dt>
                      <code>{c.code}</code>
                    </dt>
                    <dd>{t(c.key)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
        </div>
      </div>

      <div className="ar-actionbar">
        <button type="button" className="btn big ghost" onClick={onBack}>
          {t('back')}
        </button>
        <span className="ar-actionbar-spacer" />
        <button type="button" className="btn big primary" disabled={!okNow} onClick={() => result.kind === 'ok' && onContinue(result.draft)}>
          {t('abcNext')}
          <ArrowRight size={22} aria-hidden="true" />
        </button>
      </div>

      {confirm && (
        <Modal onClose={() => setConfirm(null)} labelledBy="ar-replace-title">
          <div className="ar-modal">
            <h2 id="ar-replace-title">{confirm === 'clear' ? t('clearTitle') : t('replaceTitle')}</h2>
            <p className="muted">{confirm === 'clear' ? t('clearBody') : t('replaceBody')}</p>
            <div className="ar-modal-actions">
              <button type="button" className="btn big" onClick={() => setConfirm(null)}>
                {t('cancel')}
              </button>
              <button type="button" className="btn big primary" onClick={() => (confirm === 'clear' ? applyClear() : applyPreset(confirm))}>
                {confirm === 'clear' ? t('abcClear') : t('replaceYes')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
