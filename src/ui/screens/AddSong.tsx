import { Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SongDraft } from '../../core/contracts';
import { toast } from '../appStore';
import { Modal } from '../components/common';
import { repo } from '../data';
import { navigate } from '../router';
import { AbcEditor } from './add/AbcEditor';
import { AddStart } from './add/AddStart';
import { BackButton, scrollPageTop } from './add/controls';
import { FILE_ACCEPT, MAX_FILE_BYTES, MIDI_ACCEPT, XML_ACCEPT, fileTooLargeError, parseFileBytes } from './add/importApi';
import { ImportPreview } from './add/ImportPreview';
import { applyEdit, canSave, finalSong, newReadingItem, readyItem, type ImportEdit, type ImportItem } from './add/importModel';
import { Recorder } from './add/Recorder';
import { useAddStrings } from './add/strings';
import './add/add.css';

type Stage = 'start' | 'import' | 'abc' | 'record';

/** "Nummer toevoegen": files (MIDI / MusicXML / ABC), typed ABC, or a recording. */
export default function AddSong() {
  const t = useAddStrings();
  const [stage, setStage] = useState<Stage>('start');
  const [items, setItems] = useState<ImportItem[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const savedRef = useRef<{ id: string; title: string }[]>([]);
  const dragDepth = useRef(0);
  const savingRef = useRef(false);
  const activeKeyRef = useRef(activeKey);
  activeKeyRef.current = activeKey;

  const updateItem = useCallback((key: string, fn: (it: ImportItem) => ImportItem) => {
    setItems((prev) => {
      const next = prev.map((it) => (it.key === key ? fn(it) : it));
      itemsRef.current = next;
      return next;
    });
  }, []);

  // ---------------------------------------------------------------- reading files
  const addFiles = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      const fresh = files.map((f) => newReadingItem(f.name));
      const kept = itemsRef.current.filter((i) => i.status !== 'error' && i.origin === 'file');
      const current = kept.find((i) => i.key === activeKeyRef.current && i.status === 'ready');
      const next = [...kept, ...fresh];
      itemsRef.current = next;
      setItems(next);
      setActiveKey(current ? current.key : fresh[0].key);
      setStage('import');
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const key = fresh[i].key;
        try {
          if (f.size > MAX_FILE_BYTES) throw fileTooLargeError();
          const bytes = new Uint8Array(await f.arrayBuffer());
          const draft = await parseFileBytes(bytes, f.name);
          updateItem(key, (cur) => readyItem(cur, draft, bytes));
        } catch (e) {
          console.info('import failed', f.name, e);
          updateItem(key, (cur) => ({ ...cur, status: 'error', error: e }));
        }
      }
    },
    [updateItem],
  );

  const pick = (accept: string) => {
    const el = fileRef.current;
    if (!el) return;
    el.accept = accept;
    el.value = '';
    el.click();
  };

  // ---------------------------------------------------------------- drag & drop anywhere on the page
  const acceptsDrop = stage === 'start' || stage === 'import';
  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  const onDragEnter = (e: React.DragEvent) => {
    if (!acceptsDrop || !hasFiles(e)) return;
    e.preventDefault();
    dragDepth.current++;
    setDragging(true);
  };
  const onDragOver = (e: React.DragEvent) => {
    if (!acceptsDrop || !hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const onDragLeave = () => {
    if (!dragging) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };
  const onDrop = (e: React.DragEvent) => {
    if (!acceptsDrop) return;
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length) void addFiles(files);
  };
  useEffect(() => {
    // A file dropped next to the drop target must never make the browser navigate away.
    const block = (e: DragEvent) => {
      if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) e.preventDefault();
    };
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => {
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
    };
  }, []);

  // A new step (or another file) starts at the top of the page.
  const pageRef = useRef<HTMLDivElement>(null);
  const firstView = useRef(true);
  useEffect(() => {
    if (firstView.current) {
      firstView.current = false;
      return;
    }
    scrollPageTop(pageRef.current);
  }, [stage, activeKey]);

  // ---------------------------------------------------------------- flow
  const resetToStart = () => {
    itemsRef.current = [];
    setItems([]);
    setActiveKey(null);
    setStage('start');
  };

  const finish = () => {
    const saved = savedRef.current;
    if (saved.length === 1) {
      toast(t('savedOne', { title: saved[0].title }));
      navigate({ name: 'song', id: saved[0].id }, { replace: true });
    } else if (saved.length > 1) {
      toast(t('savedMany', { n: saved.length }));
      navigate({ name: 'home' }, { replace: true });
    } else resetToStart();
  };

  /** Go to the next item that still needs attention, or finish. */
  const advance = (list: ImportItem[], fromKey: string) => {
    const open = (i: ImportItem) => i.status === 'ready' || i.status === 'reading' || i.status === 'error';
    const idx = list.findIndex((i) => i.key === fromKey);
    const next = [...list.slice(idx + 1), ...list.slice(0, Math.max(0, idx))].find(open);
    if (next) setActiveKey(next.key);
    else finish();
  };

  const saveOne = async (item: ImportItem) => {
    const song = finalSong(item, t('untitled'));
    if (!song) throw new Error('nothing to save');
    const saved = await repo.saveSong(song);
    savedRef.current.push({ id: saved.id, title: saved.title });
    updateItem(item.key, (it) => ({ ...it, status: 'saved' }));
  };

  const active = items.find((i) => i.key === activeKey) ?? null;

  const onSave = async () => {
    if (!active || !canSave(active) || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await saveOne(active);
      advance(itemsRef.current, active.key);
    } catch (e) {
      console.error('save failed', e);
      toast(t('saveFailed'), 'err');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const onSaveAll = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    let failed: ImportItem | null = null;
    for (const it of itemsRef.current.filter(canSave)) {
      try {
        await saveOne(it);
      } catch (e) {
        console.error('save failed', e);
        failed = it;
        break;
      }
    }
    savingRef.current = false;
    setSaving(false);
    if (failed) {
      toast(t('saveFailed'), 'err');
      setActiveKey(failed.key);
      return;
    }
    const rest = itemsRef.current.find((i) => i.status === 'reading' || i.status === 'error');
    if (rest) setActiveKey(rest.key);
    else finish();
  };

  const onSkip = () => {
    if (!active) return;
    updateItem(active.key, (it) => ({ ...it, status: 'skipped' }));
    advance(itemsRef.current, active.key);
  };

  const onRemove = () => {
    if (!active) return;
    const list = itemsRef.current.filter((i) => i.key !== active.key);
    itemsRef.current = list;
    setItems(list);
    const next = list.find((i) => i.status === 'ready' || i.status === 'reading' || i.status === 'error');
    if (next) setActiveKey(next.key);
    else finish();
  };

  const onCancel = () => {
    if (active?.origin === 'abc') {
      resetToStart();
      setStage('abc');
      return;
    }
    const unsaved = itemsRef.current.some((i) => i.status === 'ready');
    if (unsaved) setConfirmCancel(true);
    else if (savedRef.current.length) finish();
    else resetToStart();
  };

  const onAbcContinue = (draft: SongDraft) => {
    const base = { ...newReadingItem(''), origin: 'abc' as const };
    const item = readyItem(base, draft, undefined);
    const genericTitle = !item.edit.title || item.edit.title.toUpperCase() === 'ABC';
    const ready: ImportItem = genericTitle ? { ...item, edit: { ...item.edit, title: t('abcDefaultTitle') } } : item;
    itemsRef.current = [ready];
    setItems([ready]);
    setActiveKey(ready.key);
    setStage('import');
  };

  const onEdit = (patch: Partial<ImportEdit>) => {
    if (!active) return;
    updateItem(active.key, (it) => applyEdit(it, patch));
  };

  // ---------------------------------------------------------------- render
  let body;
  if (stage === 'abc') {
    body = (
      <>
        <div className="ar-stage-head">
          <BackButton t={t} onClick={() => setStage('start')} />
          <h1>{t('abcTitle')}</h1>
          <p className="muted ar-lead">{t('abcLead')}</p>
        </div>
        <AbcEditor t={t} onBack={() => setStage('start')} onContinue={onAbcContinue} />
      </>
    );
  } else if (stage === 'record') {
    body = <Recorder t={t} onExit={() => setStage('start')} />;
  } else if (stage === 'import' && active) {
    body = (
      <>
        <div className="ar-stage-head">
          <BackButton t={t} onClick={onCancel} disabled={saving} />
          <h1>{active.status === 'ready' ? t('previewTitle') : t('addTitle')}</h1>
        </div>
        <ImportPreview
          t={t}
          item={active}
          items={items}
          saving={saving}
          onEdit={onEdit}
          onSelect={setActiveKey}
          onSave={onSave}
          onSkip={onSkip}
          onSaveAll={onSaveAll}
          onRemove={onRemove}
          onPickAnother={() => pick(FILE_ACCEPT)}
          onCancel={onCancel}
        />
      </>
    );
  } else {
    body = (
      <AddStart
        t={t}
        dragging={dragging}
        onPickAny={() => pick(FILE_ACCEPT)}
        onMethod={(m) => {
          if (m === 'midi') pick(MIDI_ACCEPT);
          else if (m === 'xml') pick(XML_ACCEPT);
          else setStage(m);
        }}
      />
    );
  }

  return (
    <div ref={pageRef} className="page ar-page" onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <input
        ref={fileRef}
        type="file"
        multiple
        hidden
        accept={FILE_ACCEPT}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length) void addFiles(files);
        }}
      />
      {body}

      {dragging && stage === 'import' && (
        <div className="ar-drop-overlay" aria-hidden="true">
          <div>
            <Upload size={40} />
            <span>{t('dropActive')}</span>
          </div>
        </div>
      )}

      {confirmCancel && (
        <Modal onClose={() => setConfirmCancel(false)} labelledBy="ar-cancel-title">
          <div className="ar-modal">
            <h2 id="ar-cancel-title">{t('discardTitle')}</h2>
            <p className="muted">{t('discardBody')}</p>
            <div className="ar-modal-actions">
              <button type="button" className="btn big" onClick={() => setConfirmCancel(false)}>
                {t('keepGoing')}
              </button>
              <button
                type="button"
                className="btn big primary"
                onClick={() => {
                  setConfirmCancel(false);
                  if (savedRef.current.length) finish();
                  else resetToStart();
                }}
              >
                {t('discardYes')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
