import { Cloud, CloudCheck, CloudOff, HardDrive, LoaderCircle, LogIn, LogOut, RefreshCw, ShieldCheck, UserRound, WifiOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast, useAppStore } from '../../../appStore';
import { Modal } from '../../../components/common';
import { useSyncStatus } from '../../../data';
import { useStrings } from '../../../i18n';
import { S } from '../strings';
import { Callout, Group, SectionHead, StatusDot, type Tone } from '../ui';

type Cloud = 'checking' | 'none' | 'ready';
type Busy = null | 'google' | 'sync' | 'signout' | 'backup' | 'retry';

function useCloudConfigured(): Cloud {
  const [cloud, setCloud] = useState<Cloud>('checking');
  useEffect(() => {
    let alive = true;
    import('../../../../data/firebase')
      .then((m) => m.getFirebaseConfig())
      .then((c) => alive && setCloud(c ? 'ready' : 'none'))
      .catch(() => alive && setCloud('none'));
    return () => {
      alive = false;
    };
  }, []);
  return cloud;
}

/** "5 min geleden" style relative time. */
export function useAgo() {
  const t = useStrings(S);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  return (ms: number) => {
    const d = Math.max(0, now - ms);
    if (d < 60_000) return t('justNow');
    if (d < 3_600_000) return t('minutesAgo', { n: Math.floor(d / 60_000) });
    if (d < 86_400_000) return t('hoursAgo', { n: Math.floor(d / 3_600_000) });
    return t('daysAgo', { n: Math.floor(d / 86_400_000) });
  };
}

function Avatar({ name, photo }: { name: string; photo: string | null }) {
  const [broken, setBroken] = useState(false);
  const initial = (name.trim()[0] ?? '?').toUpperCase();
  return (
    <span className="ac-avatar" aria-hidden="true">
      {photo && !broken ? <img src={photo} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} /> : initial}
    </span>
  );
}

export function AccountSection({ headingId }: { headingId: string }) {
  const t = useStrings(S);
  const lang = useAppStore((s) => s.settings.language);
  const cloud = useCloudConfigured();
  const status = useSyncStatus();
  const ago = useAgo();
  const [busy, setBusy] = useState<Busy>(null);
  const [confirmOut, setConfirmOut] = useState(false);

  // Firebase is configured but sync has not started yet (boot starts it shortly after launch).
  useEffect(() => {
    if (cloud === 'ready' && status.state === 'local-only') void import('../../../../data/sync').then((m) => m.startSync());
  }, [cloud, status.state]);

  const act = async (kind: Exclude<Busy, null>, fn: (sync: typeof import('../../../../data/sync')) => Promise<void>) => {
    setBusy(kind);
    try {
      const sync = await import('../../../../data/sync');
      await fn(sync);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(t('accFailed', { msg }), 'err');
    } finally {
      setBusy(null);
    }
  };

  const google = () =>
    act('google', async (sync) => {
      const u = await sync.signInWithGoogle();
      if (u && !u.isAnonymous) toast(t('accSignedIn', { name: u.displayName ?? u.email ?? '' }));
    });
  const syncNow = () => act('sync', (sync) => sync.syncNow());
  const backup = () => act('backup', async (sync) => void (await sync.enableCloudBackup()));
  const retry = () =>
    act('retry', async (sync) => {
      await sync.startSync();
      await sync.syncNow();
    });
  const signOut = () =>
    act('signout', async (sync) => {
      await sync.signOut();
      setConfirmOut(false);
      toast(t('accSignedOut'));
    });

  const spin = (k: Busy) => (busy === k ? <LoaderCircle size={18} className="st-spin" /> : null);
  const user = status.user;

  let content;
  if (cloud === 'checking' || (cloud === 'ready' && status.state === 'local-only')) {
    content = (
      <Group>
        <div className="ac-hero" aria-busy="true">
          <span className="skeleton" style={{ width: 64, height: 64, borderRadius: 32 }} />
          <div className="col" style={{ gap: 8, flex: 1 }}>
            <span className="skeleton" style={{ width: '50%', height: 20 }} />
            <span className="skeleton" style={{ width: '80%', height: 14 }} />
          </div>
        </div>
        <p className="small muted">{t('accChecking')}</p>
      </Group>
    );
  } else if (cloud === 'none') {
    content = (
      <Group>
        <div className="ac-hero">
          <span className="ac-hero-ico local" aria-hidden="true">
            <HardDrive size={30} />
          </span>
          <div>
            <h3>{t('accLocalTitle')}</h3>
            <p className="muted">{t('accLocalHint')}</p>
          </div>
        </div>
        <Callout tone="info">{t('accLocalTip')}</Callout>
      </Group>
    );
  } else if (!user) {
    content = (
      <Group>
        <div className="ac-hero">
          <span className="ac-hero-ico" aria-hidden="true">
            <Cloud size={30} />
          </span>
          <div>
            <h3>{t('accSignedOutTitle')}</h3>
            <p className="muted">{t('accSignedOutHint')}</p>
            {status.message && lang === 'nl' && <p className="small muted ac-msg">{status.message}</p>}
          </div>
        </div>
        <div className="row wrap">
          <button type="button" className="btn primary big ac-google" onClick={() => void google()} disabled={busy !== null}>
            {spin('google') ?? <LogIn size={18} />}
            {t('accGoogle')}
          </button>
          <button type="button" className="btn" onClick={() => void backup()} disabled={busy !== null}>
            {spin('backup') ?? <CloudCheck size={18} />}
            {t('accBackupAnon')}
          </button>
        </div>
      </Group>
    );
  } else {
    let tone: Tone = 'ok';
    let line = t('accSynced');
    if (status.state === 'error') {
      tone = 'err';
      line = t('accErrorTitle');
    } else if (status.offline) {
      tone = 'warn';
      line = t('accOffline');
    } else if (status.state === 'syncing') {
      tone = 'busy';
      line = status.pending > 0 ? t('accPending', { n: status.pending }) : t('accSyncing');
    }
    const name = user.isAnonymous ? t('accAnonTitle') : (user.displayName ?? user.email ?? '');
    content = (
      <>
        {status.state === 'error' && (
          <Callout
            tone="err"
            icon={<CloudOff size={20} />}
            title={t('accErrorTitle')}
            action={
              <button type="button" className="btn sm" onClick={() => void retry()} disabled={busy !== null}>
                {spin('retry') ?? <RefreshCw size={16} />}
                {t('accRetry')}
              </button>
            }
          >
            {status.message}
          </Callout>
        )}
        <Group>
          <div className="ac-hero">
            {user.isAnonymous ? (
              <span className="ac-hero-ico ok" aria-hidden="true">
                <ShieldCheck size={30} />
              </span>
            ) : (
              <Avatar name={name} photo={user.photoURL} />
            )}
            <div className="ac-who">
              {!user.isAnonymous && <span className="small muted">{t('accSignedInAs')}</span>}
              <h3>{name}</h3>
              {user.isAnonymous ? <p className="muted">{t('accAnonHint')}</p> : user.email && <p className="muted">{user.email}</p>}
            </div>
          </div>
          <div className="ac-sync" aria-live="polite">
            <StatusDot tone={tone} />
            <span className="ac-sync-line">{line}</span>
            {status.offline && <WifiOff size={16} aria-hidden="true" />}
            <span className="small muted ac-sync-when">{status.lastSyncedAt > 0 ? t('accLastSync', { when: ago(status.lastSyncedAt) }) : t('accNever')}</span>
          </div>
          <div className="row wrap">
            {user.isAnonymous && (
              <button type="button" className="btn primary" onClick={() => void google()} disabled={busy !== null}>
                {spin('google') ?? <LogIn size={18} />}
                {t('accLinkGoogle')}
              </button>
            )}
            <button type="button" className="btn" onClick={() => void syncNow()} disabled={busy !== null}>
              {spin('sync') ?? <RefreshCw size={18} />}
              {t('accSyncNow')}
            </button>
            <button type="button" className="btn ghost" onClick={() => setConfirmOut(true)} disabled={busy !== null}>
              <LogOut size={18} />
              {t('accSignOut')}
            </button>
          </div>
        </Group>
      </>
    );
  }

  return (
    <div className="st-section">
      <SectionHead id={headingId} title={t('accTitle')} sub={t('accSub')} />
      {content}
      <p className="ac-privacy small muted">
        <ShieldCheck size={16} aria-hidden="true" />
        {t('accPrivacy')}
      </p>
      {confirmOut && (
        <Modal onClose={() => busy === null && setConfirmOut(false)} labelledBy="ac-out-title">
          <div className="st-confirm">
            <span className="st-confirm-ico" aria-hidden="true">
              <UserRound size={28} />
            </span>
            <h2 id="ac-out-title">{t('accSignOutTitle')}</h2>
            <p className="muted">{t('accSignOutBody')}</p>
            <div className="st-confirm-actions">
              <button type="button" className="btn ghost" onClick={() => setConfirmOut(false)} disabled={busy !== null}>
                {t('cancel')}
              </button>
              <button type="button" className="btn dark" onClick={() => void signOut()} disabled={busy !== null}>
                {spin('signout') ?? <LogOut size={18} />}
                {t('accSignOut')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
