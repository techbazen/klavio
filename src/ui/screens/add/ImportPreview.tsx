import {
  AlertTriangle,
  Check,
  CircleSlash,
  Drum,
  EyeOff,
  FileMusic,
  FileWarning,
  Loader2,
  Piano,
  Split,
  Trash2,
  Upload,
} from 'lucide-react';
import { useMemo } from 'react';
import type { ImportTrack } from '../../../core/contracts';
import { Segmented } from '../../components/common';
import { useLang } from '../../i18n';
import { HandBadges, HandModePicker, PlayButton, SongFacts, SplitSlider, TransposeControl } from './controls';
import { importErrorText, type TrackRole } from './importApi';
import { buildPreviewSong, canSave, isMidiItem, usesSplit, type ImportEdit, type ImportItem } from './importModel';
import { PianoRoll } from './PianoRoll';
import { usePreviewPlayer } from './previewPlayer';
import { prettyNote } from './songTools';
import type { Tr } from './strings';

interface Props {
  t: Tr;
  item: ImportItem;
  items: ImportItem[];
  saving: boolean;
  onEdit: (patch: Partial<ImportEdit>) => void;
  onSelect: (key: string) => void;
  onSave: () => void;
  onSkip: () => void;
  onSaveAll: () => void;
  onRemove: () => void;
  onPickAnother: () => void;
  onCancel: () => void;
}

export function ImportPreview(props: Props) {
  const { t, item, items } = props;
  const multi = items.length > 1;
  return (
    <div className="ar-import">
      {multi && <FileStrip t={t} items={items} activeKey={item.key} onSelect={props.onSelect} />}
      {item.status === 'reading' ? (
        <ReadingCard t={t} name={item.fileName} />
      ) : item.status === 'error' ? (
        <ErrorCard {...props} />
      ) : (
        <PreviewBody {...props} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- file strip

function statusIcon(it: ImportItem) {
  switch (it.status) {
    case 'reading':
      return <Loader2 size={16} className="ar-spin" aria-hidden="true" />;
    case 'saved':
      return <Check size={16} aria-hidden="true" />;
    case 'error':
      return <AlertTriangle size={16} aria-hidden="true" />;
    case 'skipped':
      return <CircleSlash size={16} aria-hidden="true" />;
    default:
      return <FileMusic size={16} aria-hidden="true" />;
  }
}

function statusText(it: ImportItem, t: Tr): string {
  return t(
    it.status === 'reading' ? 'stReading' : it.status === 'saved' ? 'stSaved' : it.status === 'error' ? 'stError' : it.status === 'skipped' ? 'stSkipped' : 'stReady',
  );
}

function FileStrip({ t, items, activeKey, onSelect }: { t: Tr; items: ImportItem[]; activeKey: string; onSelect: (k: string) => void }) {
  const idx = items.findIndex((i) => i.key === activeKey);
  return (
    <div className="ar-strip" role="group" aria-label={t('filesTitle')}>
      <span className="ar-strip-count num">{t('fileOf', { i: idx + 1, n: items.length })}</span>
      <div className="ar-strip-list">
        {items.map((it) => {
          const done = it.status === 'saved' || it.status === 'skipped';
          return (
            <button
              key={it.key}
              type="button"
              className={`ar-file-chip st-${it.status}`}
              aria-pressed={it.key === activeKey}
              disabled={done}
              onClick={() => onSelect(it.key)}
              title={`${it.fileName || it.edit.title} · ${statusText(it, t)}`}
            >
              {statusIcon(it)}
              <span className="ar-file-name">{it.edit.title || it.fileName}</span>
              <span className="ar-sr">{statusText(it, t)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- reading / error

function ReadingCard({ t, name }: { t: Tr; name: string }) {
  return (
    <div className="card ar-state" role="status" aria-live="polite">
      <div className="ar-state-icon reading" aria-hidden="true">
        <FileMusic size={36} />
      </div>
      <h2>{name ? t('readingName', { name }) : t('reading')}</h2>
      <div className="ar-progress" aria-hidden="true">
        <span />
      </div>
      <div className="ar-skel-grid" aria-hidden="true">
        <div className="skeleton" style={{ height: 200 }} />
        <div className="col">
          <div className="skeleton" style={{ height: 48 }} />
          <div className="skeleton" style={{ height: 48 }} />
          <div className="skeleton" style={{ height: 96 }} />
        </div>
      </div>
    </div>
  );
}

function ErrorCard({ t, item, items, onRemove, onPickAnother, onSkip }: Props) {
  const lang = useLang();
  const msg = importErrorText(item.error, lang, t('errGeneric'));
  const others = items.some((i) => i.key !== item.key && (i.status === 'ready' || i.status === 'reading'));
  return (
    <div className="card ar-state error" role="alert">
      <div className="ar-state-icon error" aria-hidden="true">
        <FileWarning size={36} />
      </div>
      <h2>{t('errTitle')}</h2>
      {item.fileName && <p className="ar-file-label">{item.fileName}</p>}
      <p className="ar-state-msg">{msg}</p>
      <p className="muted small">{t('errTip')}</p>
      <div className="row wrap ar-state-actions">
        <button type="button" className="btn primary big" onClick={onPickAnother}>
          <Upload size={20} aria-hidden="true" />
          {t('tryAnother')}
        </button>
        {others ? (
          <button type="button" className="btn big" onClick={onSkip}>
            {t('skip')}
          </button>
        ) : (
          <button type="button" className="btn big ghost" onClick={onRemove}>
            <Trash2 size={18} aria-hidden="true" />
            {t('remove')}
          </button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- preview

function PreviewBody({ t, item, items, saving, onEdit, onSave, onSkip, onSaveAll, onCancel }: Props) {
  const lang = useLang();
  const song = useMemo(() => {
    try {
      return buildPreviewSong(item);
    } catch (e) {
      console.error('preview failed', e);
      return null;
    }
    // title/artist do not change the music: leave them out so typing stays instant
  }, [item.draft, item.songId, item.edit.handMode, item.edit.split, item.edit.transpose, item.tracks]);
  const preview = usePreviewPlayer(song);
  const midi = isMidiItem(item);
  const showSplit = usesSplit(item);
  const readyCount = items.filter((i) => i.status === 'ready').length;
  const pending = items.filter((i) => i.key !== item.key && (i.status === 'ready' || i.status === 'reading')).length;
  const ok = canSave(item) && !!song;
  const titleId = `ar-title-${item.key}`;
  const artistId = `ar-artist-${item.key}`;

  return (
    <>
      <div className="ar-preview-grid">
        <section className="card ar-preview-card" aria-label={t('previewTitle')}>
          <div className="ar-title-fields">
            <div className="field">
              <label htmlFor={titleId}>{t('fieldTitle')}</label>
              <input
                id={titleId}
                className="input ar-title-input"
                value={item.edit.title}
                placeholder={t('titlePh')}
                maxLength={120}
                onChange={(e) => onEdit({ title: e.target.value })}
                aria-invalid={!item.edit.title.trim()}
              />
            </div>
            <div className="field">
              <label htmlFor={artistId}>{t('fieldArtist')}</label>
              <input
                id={artistId}
                className="input"
                value={item.edit.artist}
                placeholder={t('artistPh')}
                maxLength={120}
                onChange={(e) => onEdit({ artist: e.target.value })}
              />
            </div>
          </div>
          {!item.edit.title.trim() && <p className="ar-hint warn">{t('needTitle')}</p>}

          <PianoRoll
            notes={song?.notes ?? []}
            lengthBeats={song?.lengthBeats ?? 0}
            timeSigs={song?.timeSigs}
            sections={song?.sections}
            split={showSplit ? item.edit.split : null}
            player={preview.player}
            onSeek={preview.seek}
            height={230}
            label={t('rollLabel')}
            emptyText={t('rollEmpty')}
          />
          <div className="ar-roll-bar">
            <PlayButton t={t} state={preview.state} onToggle={preview.toggle} disabled={!song || !song.notes.length} />
            {song && <HandBadges notes={song.notes} t={t} />}
            <span className="ar-roll-hint muted small">{t('rollHint')}</span>
          </div>

          {(item.rederiveError !== undefined || item.noTracks) && (
            <p className="ar-hint warn" role="alert">
              <AlertTriangle size={18} aria-hidden="true" />
              {item.noTracks ? t('noTracks') : importErrorText(item.rederiveError, lang, t('rederiveFailed'))}
            </p>
          )}

          {song && (
            <div className="ar-detected">
              <h3 className="ar-subhead">{t('detected')}</h3>
              <SongFacts song={song} t={t} />
            </div>
          )}
        </section>

        <div className="ar-side">
          {midi && item.tracks && (
            <section className="card ar-side-card" aria-labelledby={`tracks-${item.key}`}>
              <h3 id={`tracks-${item.key}`}>{t('tracksTitle')}</h3>
              <p className="muted small">{t('tracksLead')}</p>
              <ul className="ar-tracks">
                {item.tracks.map((tr) => (
                  <TrackRow
                    key={tr.index}
                    t={t}
                    track={tr}
                    role={item.edit.roles[tr.index] ?? tr.role}
                    onRole={(r) => onEdit({ roles: { ...item.edit.roles, [tr.index]: r } })}
                  />
                ))}
              </ul>
            </section>
          )}

          <section className="card ar-side-card" aria-labelledby={`settings-${item.key}`}>
            <h3 id={`settings-${item.key}`}>{t('settingsTitle')}</h3>
            {!midi && (
              <HandModePicker t={t} value={item.edit.handMode} onChange={(v) => onEdit({ handMode: v })} keepLabel={t('handsKeepFile')} />
            )}
            {showSplit && <SplitSlider id={`split-${item.key}`} t={t} value={item.edit.split} onChange={(v) => onEdit({ split: v })} />}
            <TransposeControl t={t} value={item.edit.transpose} onChange={(v) => onEdit({ transpose: v })} song={song} />
          </section>
        </div>
      </div>

      <div
        className={`ar-actionbar ${pending > 0 ? 'many' : ''}`}
        style={{ ['--ar-cols' as string]: pending > 0 ? (readyCount > 1 ? 3 : 2) : 1 }}
      >
        <button type="button" className="btn big ghost" onClick={onCancel} disabled={saving}>
          {item.origin === 'abc' ? t('backToEditor') : t('cancel')}
        </button>
        <span className="ar-actionbar-spacer" />
        {pending > 0 && (
          <>
            <button type="button" className="btn big" onClick={onSkip} disabled={saving}>
              {t('skip')}
            </button>
            {readyCount > 1 && (
              <button type="button" className="btn big" onClick={onSaveAll} disabled={saving}>
                {t('saveAll', { n: readyCount })}
              </button>
            )}
          </>
        )}
        <button type="button" className="btn big primary ar-save" onClick={onSave} disabled={!ok || saving}>
          {saving ? <Loader2 size={20} className="ar-spin" aria-hidden="true" /> : <Check size={22} aria-hidden="true" />}
          {saving ? t('saving') : pending > 0 ? t('saveNext') : t('saveAndPractice')}
        </button>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- tracks

function TrackRow({ t, track, role, onRole }: { t: Tr; track: ImportTrack; role: TrackRole; onRole: (r: TrackRole) => void }) {
  const name = track.name?.trim() || t('trackN', { n: track.index + 1 });
  const range = track.noteCount > 0 ? `${prettyNote(track.minMidi)}–${prettyNote(track.maxMidi)}` : '';
  const meta = [track.instrument, t('noteCount', { n: track.noteCount }), range].filter(Boolean).join(' · ');
  return (
    <li className={`ar-track role-${role}`}>
      <div className="ar-track-info">
        <span className="ar-track-icon" aria-hidden="true">
          {track.isDrums ? <Drum size={20} /> : <Piano size={20} />}
        </span>
        <div className="ar-track-text">
          <span className="ar-track-name">{name}</span>
          <span className="ar-track-meta">{meta}</span>
        </div>
        {track.isDrums && <span className="badge">{t('drums')}</span>}
      </div>
      {!track.isDrums && (
        <div className="ar-track-seg" aria-label={name} role="group">
          <Segmented<TrackRole>
            value={role}
            onChange={onRole}
            options={[
              {
                value: 'R',
                label: (
                  <>
                    <span className="ar-dot right" aria-hidden="true" />
                    {t('right')}
                  </>
                ),
              },
              {
                value: 'L',
                label: (
                  <>
                    <span className="ar-dot left" aria-hidden="true" />
                    {t('left')}
                  </>
                ),
              },
              {
                value: 'split',
                label: (
                  <>
                    <Split size={16} aria-hidden="true" />
                    {t('split')}
                  </>
                ),
              },
              {
                value: 'ignore',
                label: (
                  <>
                    <EyeOff size={16} aria-hidden="true" />
                    {t('ignore')}
                  </>
                ),
              },
            ]}
          />
        </div>
      )}
    </li>
  );
}
