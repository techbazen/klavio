import { Check, Copy, Library, Loader2, RotateCcw, SearchX, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Section, Song } from '../../core/types';
import { toast } from '../appStore';
import { Cover, Modal, Segmented } from '../components/common';
import { repo, useSong } from '../data';
import { navigate, useRouter } from '../router';
import { BackButton, Field, HandBadges, HandModePicker, PlayButton, SongFacts, SplitSlider, Stepper, TransposeControl } from './add/controls';
import { arranged, rescored, transposed, type Arrangement } from './add/importApi';
import { PianoRoll } from './add/PianoRoll';
import { usePreviewPlayer } from './add/previewPlayer';
import { SectionsEditor } from './add/SectionsEditor';
import {
  MAX_BPM,
  MIN_BPM,
  applyHandMode,
  clampBpm,
  initialBpm,
  normalizeSections,
  sameSections,
  scaleTempos,
  suggestSplit,
  type HandMode,
} from './add/songTools';
import { useAddStrings, type Tr } from './add/strings';
import { loadPrefs, makeEditableCopy, savePrefs } from './song/helpers';
import './add/add.css';

/** "Bewerken": rename, transpose, hands, tempo, sections, default version, delete. */
export default function EditSong({ id }: { id: string }) {
  const t = useAddStrings();
  const song = useSong(id);
  const [leaving, setLeaving] = useState(false);
  if (leaving || song === undefined) return <EditSkeleton t={t} />;
  if (song === null) return <NotFound t={t} />;
  if (song.source === 'builtin') return <BuiltinCopy t={t} song={song} />;
  return <Editor key={song.id} t={t} song={song} onLeaving={() => setLeaving(true)} />;
}

// ---------------------------------------------------------------- editor

interface Working {
  title: string;
  artist: string;
  notesText: string;
  transpose: number;
  bpm: number;
  handMode: HandMode;
  split: number;
  sections: Section[];
  arrangement: Arrangement;
}

function initialWorking(song: Song): Working {
  return {
    title: song.title,
    artist: song.artist ?? '',
    notesText: song.notesText ?? '',
    transpose: 0,
    bpm: initialBpm(song),
    handMode: 'keep',
    split: suggestSplit(song.notes),
    sections: song.sections.map((s) => ({ ...s })),
    arrangement: loadPrefs(song.id).arrangement,
  };
}

function isDirty(a: Working, b: Working): boolean {
  return (
    a.title !== b.title ||
    a.artist !== b.artist ||
    a.notesText !== b.notesText ||
    a.transpose !== b.transpose ||
    a.bpm !== b.bpm ||
    a.handMode !== b.handMode ||
    a.arrangement !== b.arrangement ||
    !sameSections(a.sections, b.sections)
  );
}

function Editor({ t, song, onLeaving }: { t: Tr; song: Song; onLeaving: () => void }) {
  const [initial] = useState(() => initialWorking(song));
  const [w, setW] = useState<Working>(initial);
  const [selected, setSelected] = useState<string | null>(song.sections[0]?.id ?? null);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<null | 'leave' | 'delete'>(null);
  const [deleting, setDeleting] = useState(false);
  const busy = useRef(false);
  const set = (patch: Partial<Working>) => setW((prev) => ({ ...prev, ...patch }));
  const dirty = isDirty(w, initial);
  const originalBpm = initialBpm(song);

  // The music as it will be saved (live preview of every change).
  const partName = t('pPart');
  const edited = useMemo(() => {
    let s = transposed(song, w.transpose);
    if (w.handMode !== 'keep') s = { ...s, notes: applyHandMode(s.notes, w.handMode, w.split).map((n, i) => ({ ...n, id: i })) };
    if (w.bpm !== originalBpm) s = { ...s, tempos: scaleTempos(song.tempos, w.bpm) };
    if (w.handMode !== 'keep' || w.bpm !== originalBpm) s = rescored(s);
    return { ...s, sections: normalizeSections(w.sections, s.lengthBeats, partName) };
  }, [song, w.transpose, w.handMode, w.split, w.bpm, w.sections, originalBpm, partName]);
  const preview = usePreviewPlayer(edited);
  const arrangedPreview = useMemo(() => {
    if (w.arrangement === 'full') return null;
    try {
      return arranged(edited, w.arrangement);
    } catch {
      return null;
    }
  }, [edited, w.arrangement]);

  // Closing or reloading the tab with unsaved changes asks the browser's own confirmation.
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);

  const leave = () => {
    preview.stop();
    useRouter.getState().back({ name: 'song', id: song.id });
  };
  const requestLeave = () => (dirty ? setConfirm('leave') : leave());

  const save = async () => {
    if (busy.current || !dirty) return;
    busy.current = true;
    setSaving(true);
    try {
      preview.stop();
      const notesText = w.notesText.trim();
      const next: Song = {
        ...edited,
        title: w.title.trim() || song.title,
        artist: w.artist.trim(),
        notesText: notesText || undefined,
        updatedAt: Date.now(),
      };
      await repo.saveSong(next);
      if (w.arrangement !== initial.arrangement) savePrefs(song.id, { ...loadPrefs(song.id), arrangement: w.arrangement });
      toast(t('saved'));
      useRouter.getState().back({ name: 'song', id: song.id });
    } catch (e) {
      console.error('save failed', e);
      toast(t('saveFailed'), 'err');
      busy.current = false;
      setSaving(false);
    }
  };

  const doDelete = async () => {
    if (busy.current) return;
    busy.current = true;
    setDeleting(true);
    try {
      preview.stop();
      onLeaving();
      await repo.deleteSong(song.id);
      toast(t('deleted'));
      navigate({ name: 'home' }, { replace: true });
    } catch (e) {
      console.error('delete failed', e);
      toast(t('deleteFailed'), 'err');
      busy.current = false;
      setDeleting(false);
      setConfirm(null);
    }
  };

  const selectedSection = edited.sections.find((s) => s.id === selected) ?? edited.sections[0] ?? null;

  return (
    <div className="page ar-page ar-edit">
      <div className="ar-stage-head">
        <BackButton t={t} onClick={requestLeave} disabled={saving} />
        <div className="ar-edit-title">
          <h1>{t('editTitle')}</h1>
          {dirty && <span className="badge brass">{t('changed')}</span>}
        </div>
        <p className="muted ar-lead ar-ellipsis">
          {song.title}
          {song.artist ? ` · ${song.artist}` : ''}
        </p>
      </div>

      <div className="ar-edit-grid">
        <div className="ar-edit-main">
          <section className="card ar-preview-card" aria-label={t('previewTitle')}>
            <PianoRoll
              notes={edited.notes}
              lengthBeats={edited.lengthBeats}
              timeSigs={edited.timeSigs}
              sections={edited.sections}
              selectedSectionId={selectedSection?.id ?? null}
              split={w.handMode === 'split' ? w.split : null}
              player={preview.player}
              onSeek={preview.seek}
              height={240}
              label={t('rollLabel')}
              emptyText={t('rollEmpty')}
            />
            <div className="ar-roll-bar">
              <PlayButton t={t} state={preview.state} onToggle={preview.toggle} disabled={!edited.notes.length} />
              <HandBadges notes={edited.notes} t={t} />
              <span className="ar-roll-hint muted small">{t('rollHint')}</span>
            </div>
            <SongFacts song={edited} t={t} />
          </section>
        </div>

        <div className="ar-side">
          <section className="card ar-side-card" aria-labelledby="ar-det-title">
            <h3 id="ar-det-title">{t('secDetails')}</h3>
            <div className="field">
              <label htmlFor="ar-ed-title">{t('fieldTitle')}</label>
              <input
                id="ar-ed-title"
                className="input ar-title-input"
                value={w.title}
                maxLength={120}
                placeholder={t('titlePh')}
                onChange={(e) => set({ title: e.target.value })}
                aria-invalid={!w.title.trim()}
              />
              {!w.title.trim() && <p className="ar-hint warn">{t('needTitle')}</p>}
            </div>
            <div className="field">
              <label htmlFor="ar-ed-artist">{t('fieldArtist')}</label>
              <input id="ar-ed-artist" className="input" value={w.artist} maxLength={120} placeholder={t('artistPh')} onChange={(e) => set({ artist: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="ar-ed-notes">{t('fieldNotes')}</label>
              <textarea
                id="ar-ed-notes"
                className="input ar-notes"
                value={w.notesText}
                maxLength={2000}
                rows={3}
                placeholder={t('notesPh')}
                onChange={(e) => set({ notesText: e.target.value })}
              />
            </div>
          </section>

          <section className="card ar-side-card" aria-labelledby="ar-pitch-title">
            <h3 id="ar-pitch-title">{t('secPitch')}</h3>
            <TransposeControl t={t} value={w.transpose} onChange={(v) => set({ transpose: v })} song={edited} />
            <Field
              label={t('factTempo')}
              aside={
                w.bpm !== originalBpm ? (
                  <button type="button" className="btn ghost sm ar-reset" onClick={() => set({ bpm: originalBpm })}>
                    <RotateCcw size={16} aria-hidden="true" />
                    {t('reset')}
                  </button>
                ) : undefined
              }
            >
              <div className="ar-inline">
                <Stepper
                  value={w.bpm}
                  display={t('bpm', { n: w.bpm })}
                  onDec={() => set({ bpm: clampBpm(w.bpm - 5) })}
                  onInc={() => set({ bpm: clampBpm(w.bpm + 5) })}
                  canDec={w.bpm > MIN_BPM}
                  canInc={w.bpm < MAX_BPM}
                  decLabel={t('tempoSlower')}
                  incLabel={t('tempoFaster')}
                />
                <span className="muted small">{t('tempoOriginal', { n: originalBpm })}</span>
              </div>
              <input
                type="range"
                className="ar-range"
                min={MIN_BPM}
                max={MAX_BPM}
                step={1}
                value={w.bpm}
                onChange={(e) => set({ bpm: clampBpm(Number(e.target.value)) })}
                aria-label={t('factTempo')}
                aria-valuetext={t('bpm', { n: w.bpm })}
              />
            </Field>
          </section>

          <section className="card ar-side-card" aria-labelledby="ar-hands-title">
            <h3 id="ar-hands-title">{t('secHands')}</h3>
            <HandModePicker t={t} value={w.handMode} onChange={(v) => set({ handMode: v })} keepLabel={t('handsKeepNow')} bare />
            {w.handMode === 'split' && <SplitSlider id="ar-ed-split" t={t} value={w.split} onChange={(v) => set({ split: v })} />}
          </section>

          <section className="card ar-side-card" aria-labelledby="ar-sec-title">
            <h3 id="ar-sec-title">{t('secSections')}</h3>
            <p className="muted small">{t('sectionsLead')}</p>
            <SectionsEditor
              t={t}
              song={edited}
              sections={edited.sections}
              original={initial.sections}
              selectedId={selectedSection?.id ?? null}
              onSelect={setSelected}
              onChange={(sections) => set({ sections })}
            />
          </section>

          <section className="card ar-side-card" aria-labelledby="ar-arr-title">
            <h3 id="ar-arr-title">{t('secArrangement')}</h3>
            <p className="muted small">{t('arrLead')}</p>
            <div className="ar-seg-wrap">
              <Segmented<Arrangement>
                value={w.arrangement}
                onChange={(v) => set({ arrangement: v })}
                options={[
                  { value: 'easy', label: t('arrEasy') },
                  { value: 'medium', label: t('arrMedium') },
                  { value: 'full', label: t('arrFull') },
                ]}
              />
            </div>
            <p className="ar-caption">{t(w.arrangement === 'easy' ? 'arrEasyCap' : w.arrangement === 'medium' ? 'arrMediumCap' : 'arrFullCap')}</p>
            {arrangedPreview && (
              <PianoRoll
                notes={arrangedPreview.notes}
                lengthBeats={arrangedPreview.lengthBeats}
                timeSigs={arrangedPreview.timeSigs}
                height={96}
                label={t('rollLabel')}
              />
            )}
          </section>

          <section className="card ar-side-card ar-danger" aria-labelledby="ar-del-title">
            <h3 id="ar-del-title">{t('secDanger')}</h3>
            <p className="muted small">{t('deleteCaption')}</p>
            <button type="button" className="btn ar-danger-btn" onClick={() => setConfirm('delete')}>
              <Trash2 size={18} aria-hidden="true" />
              {t('deleteSong')}
            </button>
          </section>
        </div>
      </div>

      <div className="ar-actionbar">
        <button type="button" className="btn big ghost" onClick={requestLeave} disabled={saving}>
          {t('cancel')}
        </button>
        <span className="ar-actionbar-spacer" />
        <button type="button" className="btn big primary ar-save" onClick={save} disabled={!dirty || saving || !w.title.trim()}>
          {saving ? <Loader2 size={20} className="ar-spin" aria-hidden="true" /> : <Check size={22} aria-hidden="true" />}
          {saving ? t('saving') : t('save')}
        </button>
      </div>

      {confirm === 'leave' && (
        <Modal onClose={() => setConfirm(null)} labelledBy="ar-leave-title">
          <div className="ar-modal">
            <h2 id="ar-leave-title">{t('unsavedTitle')}</h2>
            <p className="muted">{t('unsavedBody')}</p>
            <div className="ar-modal-actions">
              <button type="button" className="btn big" onClick={() => setConfirm(null)}>
                {t('unsavedKeep')}
              </button>
              <button type="button" className="btn big primary" onClick={leave}>
                {t('unsavedDiscard')}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {confirm === 'delete' && (
        <Modal onClose={() => !deleting && setConfirm(null)} labelledBy="ar-delete-title">
          <div className="ar-modal">
            <span className="ar-modal-icon danger" aria-hidden="true">
              <Trash2 size={28} />
            </span>
            <h2 id="ar-delete-title">{t('deleteTitle', { title: song.title })}</h2>
            <p className="muted">{t('deleteBody')}</p>
            <div className="ar-modal-actions">
              <button type="button" className="btn big" onClick={() => setConfirm(null)} disabled={deleting}>
                {t('cancel')}
              </button>
              <button type="button" className="btn big ar-danger-solid" onClick={doDelete} disabled={deleting}>
                {deleting ? <Loader2 size={20} className="ar-spin" aria-hidden="true" /> : <Trash2 size={20} aria-hidden="true" />}
                {t('deleteYes')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- built-in songs

function BuiltinCopy({ t, song }: { t: Tr; song: Song }) {
  const [busy, setBusy] = useState(false);
  const copy = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const c = makeEditableCopy(song, t('copySuffix'));
      await repo.saveSong(c);
      toast(t('copyDone'));
      navigate({ name: 'edit', id: c.id }, { replace: true });
    } catch (e) {
      console.error('copy failed', e);
      toast(t('failed'), 'err');
      setBusy(false);
    }
  };
  return (
    <div className="page ar-page">
      <div className="ar-stage-head">
        <BackButton t={t} onClick={() => useRouter.getState().back({ name: 'song', id: song.id })} />
      </div>
      <div className="card ar-builtin">
        <Cover song={song} w={440} h={300} className="ar-builtin-cover" />
        <div className="ar-builtin-text">
          <p className="ar-kicker">{song.title}</p>
          <h1>{t('builtinTitle')}</h1>
          <p className="muted">{t('builtinBody')}</p>
          <div className="row wrap" style={{ gap: 12, marginTop: 8 }}>
            <button type="button" className="btn primary big" onClick={copy} disabled={busy}>
              {busy ? <Loader2 size={20} className="ar-spin" aria-hidden="true" /> : <Copy size={20} aria-hidden="true" />}
              {t('makeCopy')}
            </button>
            <button type="button" className="btn big ghost" onClick={() => useRouter.getState().back({ name: 'song', id: song.id })}>
              {t('cancel')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- states

function EditSkeleton({ t }: { t: Tr }) {
  return (
    <div className="page ar-page" aria-busy="true">
      <span className="ar-sr" role="status">
        {t('loading')}
      </span>
      <div className="ar-stage-head" aria-hidden="true">
        <div className="skeleton" style={{ width: 90, height: 36 }} />
        <div className="skeleton" style={{ width: 220, height: 40, marginTop: 8 }} />
        <div className="skeleton" style={{ width: 300, height: 20, marginTop: 8 }} />
      </div>
      <div className="ar-edit-grid" aria-hidden="true">
        <div className="col" style={{ gap: 18 }}>
          <div className="skeleton" style={{ height: 380, borderRadius: 18 }} />
          <div className="skeleton" style={{ height: 220, borderRadius: 18 }} />
        </div>
        <div className="col" style={{ gap: 18 }}>
          <div className="skeleton" style={{ height: 250, borderRadius: 18 }} />
          <div className="skeleton" style={{ height: 200, borderRadius: 18 }} />
          <div className="skeleton" style={{ height: 160, borderRadius: 18 }} />
        </div>
      </div>
    </div>
  );
}

function NotFound({ t }: { t: Tr }) {
  return (
    <div className="page ar-page">
      <div className="ar-stage-head">
        <BackButton t={t} onClick={() => useRouter.getState().back({ name: 'home' })} />
      </div>
      <div className="card ar-state">
        <div className="ar-state-icon error" aria-hidden="true">
          <SearchX size={36} />
        </div>
        <h2>{t('nfTitle')}</h2>
        <p className="muted">{t('nfBody')}</p>
        <button type="button" className="btn primary big" onClick={() => navigate({ name: 'home' }, { replace: true })}>
          <Library size={20} aria-hidden="true" />
          {t('nfBack')}
        </button>
      </div>
    </div>
  );
}
