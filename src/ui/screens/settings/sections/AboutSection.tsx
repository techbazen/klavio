import {
  ClipboardCopy,
  Copy,
  Download,
  FileUp,
  Heart,
  LoaderCircle,
  MonitorSmartphone,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import pkg from '../../../../../package.json';
import { getAudioEngine } from '../../../../audio/engine';
import { toast, useAppStore } from '../../../appStore';
import { Modal } from '../../../components/common';
import { Logo } from '../../../components/Logo';
import { repo, useSyncStatus } from '../../../data';
import { useLang, useStrings } from '../../../i18n';
import { navigate } from '../../../router';
import { diagnosticsReport } from '../../../services/diagnostics';
import { backupFileName, buildBackup, copyText, downloadText, parseBackup, restoreBackup, type ParsedBackup } from '../dataTransfer';
import { browserLabel, inputEnv } from '../env';
import { flushSettings } from '../persist';
import { S } from '../strings';
import { Callout, Group, SectionHead } from '../ui';

export const APP_VERSION: string = (import.meta.env.VITE_APP_VERSION as string | undefined) ?? pkg.version;

function CopyModal({ title, hint, text, onClose }: { title: string; hint: string; text: string; onClose: () => void }) {
  const t = useStrings(S);
  const ref = useRef<HTMLTextAreaElement>(null);
  return (
    <Modal onClose={onClose} labelledBy="copy-title">
      <div className="st-modal">
        <h2 id="copy-title">{title}</h2>
        <p className="muted">{hint}</p>
        <textarea ref={ref} className="input ab-copy" readOnly value={text} aria-label={title} />
        <div className="st-confirm-actions">
          <button
            type="button"
            className="btn"
            onClick={() => {
              ref.current?.focus();
              ref.current?.select();
            }}
          >
            <ClipboardCopy size={18} />
            {t('dataSelectAll')}
          </button>
          <button type="button" className="btn primary" onClick={onClose}>
            {t('close')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function ImportModal({ onClose }: { onClose: () => void }) {
  const t = useStrings(S);
  const lang = useLang();
  const file = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [parsed, setParsed] = useState<ParsedBackup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const check = (raw: string) => {
    const r = parseBackup(raw);
    if (r.ok) {
      setParsed(r.value);
      setError(null);
    } else {
      setParsed(null);
      setError(r.error === 'empty' ? t('importEmpty') : t('importInvalid'));
    }
  };

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      check(await f.text());
    } catch {
      setError(t('importInvalid'));
    }
  };

  const restore = async () => {
    if (!parsed) return;
    setBusy(0);
    try {
      const res = await restoreBackup(parsed.backup, (p) => setBusy(p));
      useAppStore.getState().setSettingsLocal(res.settings);
      toast(t('importDone', { songs: res.songs }));
      const skipped = res.failed + parsed.invalid;
      if (skipped > 0) toast(t('importSkipped', { n: skipped }), 'err');
      onClose();
    } catch (e) {
      console.error('restore failed', e);
      toast(t('importFailed'), 'err');
      setBusy(null);
    }
  };

  const b = parsed?.backup;
  const date = b?.exportedAt ? new Date(b.exportedAt) : null;
  return (
    <Modal onClose={() => busy === null && onClose()} labelledBy="imp-title">
      <div className="st-modal">
        <h2 id="imp-title">{t('importTitle')}</h2>
        {!parsed ? (
          <>
            <p className="muted">{t('dataImportHint')}</p>
            <input
              ref={file}
              type="file"
              accept="application/json,.json"
              className="st-vh"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => void onFile(e.target.files?.[0])}
            />
            <button type="button" className="btn primary big ab-pick" onClick={() => file.current?.click()}>
              <FileUp size={22} />
              {t('importPick')}
            </button>
            <div className="ab-or">
              <span>{t('importOr')}</span>
            </div>
            <textarea className="input ab-paste" value={text} onChange={(e) => setText(e.target.value)} placeholder={t('importPaste')} aria-label={t('importPaste')} />
            {error && <Callout tone="err">{error}</Callout>}
            <div className="st-confirm-actions">
              <button type="button" className="btn ghost" onClick={onClose}>
                {t('cancel')}
              </button>
              <button type="button" className="btn" disabled={!text.trim()} onClick={() => check(text)}>
                {t('importCheck')}
              </button>
            </div>
          </>
        ) : (
          <>
            <Callout tone="ok" title={t('importSummary', { songs: b!.songs.length, sessions: b!.sessions.length, progress: b!.progress.length })}>
              {date && !Number.isNaN(date.getTime())
                ? t('importFrom', { date: date.toLocaleDateString(lang === 'nl' ? 'nl-NL' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) })
                : null}
            </Callout>
            {busy !== null && (
              <div className="ab-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(busy * 100)}>
                <span style={{ width: `${Math.round(busy * 100)}%` }} />
              </div>
            )}
            <div className="st-confirm-actions">
              <button type="button" className="btn ghost" onClick={() => setParsed(null)} disabled={busy !== null}>
                {t('cancel')}
              </button>
              <button type="button" className="btn primary" onClick={() => void restore()} disabled={busy !== null}>
                {busy !== null ? <LoaderCircle size={18} className="st-spin" /> : <Upload size={18} />}
                {busy !== null ? t('importBusy', { n: Math.round(busy * 100) }) : t('importConfirm')}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function WipeModal({ onClose, onBackup }: { onClose: () => void; onBackup: () => void }) {
  const t = useStrings(S);
  const sync = useSyncStatus();
  const [busy, setBusy] = useState(false);
  const wipe = async () => {
    setBusy(true);
    try {
      await flushSettings();
      await repo.resetLocalData();
      // Start fresh: boot re-installs the built-in songs and shows the introduction.
      location.reload();
    } catch (e) {
      console.error('reset failed', e);
      toast(t('wipeFailed'), 'err');
      setBusy(false);
    }
  };
  return (
    <Modal onClose={() => !busy && onClose()} labelledBy="wipe-title">
      <div className="st-confirm">
        <span className="st-confirm-ico danger" aria-hidden="true">
          <Trash2 size={28} />
        </span>
        <h2 id="wipe-title">{t('wipeTitle')}</h2>
        <p className="muted">{t('wipeBody')}</p>
        {sync.user && !sync.user.isAnonymous && <p className="small muted">{t('wipeCloud')}</p>}
        <div className="st-confirm-actions">
          <button type="button" className="btn ghost" onClick={onBackup} disabled={busy}>
            <Download size={18} />
            {t('wipeBackup')}
          </button>
          <button type="button" className="btn st-danger" onClick={() => void wipe()} disabled={busy}>
            {busy ? <LoaderCircle size={18} className="st-spin" /> : <Trash2 size={18} />}
            {t('wipeConfirm')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function AboutSection({ headingId }: { headingId: string }) {
  const t = useStrings(S);
  const [modal, setModal] = useState<null | 'import' | 'wipe' | { title: string; hint: string; text: string }>(null);
  const [busy, setBusy] = useState<null | 'export' | 'copy' | 'diag'>(null);
  const env = useMemo(() => inputEnv(), []);

  const makeBackup = async (mode: 'export' | 'copy') => {
    setBusy(mode);
    try {
      const json = JSON.stringify(await buildBackup(APP_VERSION));
      if (mode === 'export' && downloadText(backupFileName(), json)) toast(t('dataExported'));
      else if (await copyText(json)) toast(t('dataCopied'));
      else setModal({ title: t('dataManualTitle'), hint: t('dataManualHint'), text: json });
    } catch (e) {
      console.error('backup failed', e);
      toast(t('dataExportFailed'), 'err');
    } finally {
      setBusy(null);
    }
  };

  const copyDiagnostics = async () => {
    setBusy('diag');
    try {
      const report = await diagnosticsReport({ settings: useAppStore.getState().settings, appVersion: APP_VERSION });
      if (await copyText(report)) toast(t('deviceCopied'));
      else setModal({ title: t('deviceCopy'), hint: t('dataManualHint'), text: report });
    } finally {
      setBusy(null);
    }
  };

  const audioLatency = (() => {
    try {
      const engine = getAudioEngine();
      return engine.state === 'running' || engine.state === 'suspended' ? Math.round(engine.outputLatency * 1000) : null;
    } catch {
      return null;
    }
  })();
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;

  return (
    <div className="st-section">
      <SectionHead id={headingId} title={t('aboutTitle')} />

      <div className="ab-hero card">
        <Logo size={72} />
        <div>
          <div className="ab-name">Klavio</div>
          <p className="ab-tag">{t('aboutTagline')}</p>
          <span className="badge brass">{t('aboutVersion', { v: APP_VERSION })}</span>
        </div>
      </div>

      <Group
        title={
          <span className="row" style={{ gap: 10 }}>
            <ShieldCheck size={20} aria-hidden="true" />
            {t('privacyTitle')}
          </span>
        }
      >
        <p className="ab-text">{t('privacyBody')}</p>
      </Group>

      <Group title={t('dataTitle')}>
        <div className="ab-action">
          <div className="st-row-text">
            <div className="st-row-label">{t('dataExport')}</div>
            <div className="st-row-hint">{t('dataExportHint')}</div>
          </div>
          <div className="row wrap ab-buttons">
            <button type="button" className="btn" onClick={() => void makeBackup('copy')} disabled={busy !== null}>
              {busy === 'copy' ? <LoaderCircle size={18} className="st-spin" /> : <Copy size={18} />}
              {t('dataCopy')}
            </button>
            <button type="button" className="btn dark" onClick={() => void makeBackup('export')} disabled={busy !== null}>
              {busy === 'export' ? <LoaderCircle size={18} className="st-spin" /> : <Download size={18} />}
              {t('dataExport')}
            </button>
          </div>
        </div>
        <div className="ab-action">
          <div className="st-row-text">
            <div className="st-row-label">{t('dataImport')}</div>
            <div className="st-row-hint">{t('dataImportHint')}</div>
          </div>
          <button type="button" className="btn" onClick={() => setModal('import')}>
            <Upload size={18} />
            {t('dataImport')}
          </button>
        </div>
      </Group>

      <Group title={t('restartTitle')}>
        <div className="ab-action">
          <div className="st-row-text">
            <div className="st-row-label">{t('restartOnboarding')}</div>
            <div className="st-row-hint">{t('restartOnboardingHint')}</div>
          </div>
          <button type="button" className="btn" onClick={() => navigate({ name: 'onboarding' })}>
            <RotateCcw size={18} />
            {t('restartOnboarding')}
          </button>
        </div>
        <div className="ab-action">
          <div className="st-row-text">
            <div className="st-row-label danger">{t('wipe')}</div>
            <div className="st-row-hint">{t('wipeHint')}</div>
          </div>
          <button type="button" className="btn st-danger-ghost" onClick={() => setModal('wipe')}>
            <Trash2 size={18} />
            {t('wipe')}
          </button>
        </div>
      </Group>

      <Group
        title={
          <span className="row" style={{ gap: 10 }}>
            <Heart size={20} aria-hidden="true" />
            {t('creditsTitle')}
          </span>
        }
      >
        <ul className="ab-credits">
          <li>{t('creditPiano')}</li>
          <li>{t('creditFonts')}</li>
          <li>{t('creditSongs')}</li>
          <li>{t('creditIcons')}</li>
          <li>{t('creditLibs')}</li>
        </ul>
      </Group>

      <Group
        title={
          <span className="row" style={{ gap: 10 }}>
            <MonitorSmartphone size={20} aria-hidden="true" />
            {t('deviceTitle')}
          </span>
        }
        aside={
          <button type="button" className="btn sm" onClick={() => void copyDiagnostics()} disabled={busy !== null}>
            {busy === 'diag' ? <LoaderCircle size={16} className="st-spin" /> : <ClipboardCopy size={16} />}
            {t('deviceCopy')}
          </button>
        }
      >
        <p className="small muted">{t('deviceHint')}</p>
        <dl className="ab-dl">
          <div>
            <dt>{t('deviceScreen')}</dt>
            <dd className="num">
              {typeof window !== 'undefined' ? `${window.innerWidth} × ${window.innerHeight}` : '–'} @{dpr}x
            </dd>
          </div>
          <div>
            <dt>{t('deviceBrowser')}</dt>
            <dd>{browserLabel()}</dd>
          </div>
          <div>
            <dt>{t('deviceAudio')}</dt>
            <dd className="num">{audioLatency != null ? `${audioLatency} ms` : '–'}</dd>
          </div>
          <div>
            <dt>{t('deviceMidi')}</dt>
            <dd>{env.midi && env.secure ? t('deviceYes') : t('deviceNo')}</dd>
          </div>
          <div>
            <dt>{t('deviceMic')}</dt>
            <dd>{env.mic && env.secure ? t('deviceYes') : t('deviceNo')}</dd>
          </div>
        </dl>
      </Group>

      {modal === 'import' && <ImportModal onClose={() => setModal(null)} />}
      {modal === 'wipe' && (
        <WipeModal
          onClose={() => setModal(null)}
          onBackup={() => {
            setModal(null);
            void makeBackup('export');
          }}
        />
      )}
      {modal && typeof modal === 'object' && <CopyModal title={modal.title} hint={modal.hint} text={modal.text} onClose={() => setModal(null)} />}
    </div>
  );
}
