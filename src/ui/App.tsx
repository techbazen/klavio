import { BarChart3, Library, Plus, Settings as SettingsIcon } from 'lucide-react';
import { Suspense, lazy, useEffect, type ReactNode } from 'react';
import { useAppStore } from './appStore';
import { useUpdateStore } from './boot';
import { Toasts } from './components/common';
import { Logo } from './components/Logo';
import { useStrings } from './i18n';
import { navigate, useRouter, type Route } from './router';

const Home = lazy(() => import('./screens/Home'));
const SongDetail = lazy(() => import('./screens/SongDetail'));
const Player = lazy(() => import('./screens/Player'));
const AddSong = lazy(() => import('./screens/AddSong'));
const EditSong = lazy(() => import('./screens/EditSong'));
const Progress = lazy(() => import('./screens/Progress'));
const Settings = lazy(() => import('./screens/Settings'));
const Onboarding = lazy(() => import('./screens/Onboarding'));

const STR = {
  nl: { songs: 'Nummers', add: 'Toevoegen', progress: 'Voortgang', settings: 'Instellingen', loading: 'Laden…', update: 'Er is een nieuwe versie van Klavio.', updateBtn: 'Nu bijwerken' },
  en: { songs: 'Songs', add: 'Add', progress: 'Progress', settings: 'Settings', loading: 'Loading…', update: 'A new version of Klavio is available.', updateBtn: 'Update now' },
};

function Rail({ route }: { route: Route }) {
  const t = useStrings(STR);
  const item = (r: Route, icon: ReactNode, label: string, active: boolean) => (
    <button type="button" aria-current={active ? 'page' : undefined} onClick={() => navigate(r)}>
      {icon}
      <span>{label}</span>
    </button>
  );
  const n = route.name;
  return (
    <nav className="rail" aria-label="Hoofdmenu">
      <span className="logo">
        <Logo size={46} />
      </span>
      {item({ name: 'home' }, <Library size={26} />, t('songs'), n === 'home' || n === 'song' || n === 'edit')}
      {item({ name: 'add' }, <Plus size={26} />, t('add'), n === 'add')}
      {item({ name: 'progress' }, <BarChart3 size={26} />, t('progress'), n === 'progress')}
      <span className="spacer" />
      {item({ name: 'settings' }, <SettingsIcon size={26} />, t('settings'), n === 'settings')}
    </nav>
  );
}

function Screen({ route }: { route: Route }) {
  switch (route.name) {
    case 'home':
      return <Home />;
    case 'song':
      return <SongDetail id={route.id} />;
    case 'play':
      return <Player id={route.id} />;
    case 'add':
      return <AddSong />;
    case 'edit':
      return <EditSong id={route.id} />;
    case 'progress':
      return <Progress />;
    case 'settings':
      return <Settings />;
    case 'onboarding':
      return <Onboarding />;
  }
}

function UpdateBanner() {
  const t = useStrings(STR);
  const waiting = useUpdateStore((s) => s.waiting);
  if (!waiting) return null;
  return (
    <div className="update-banner" role="status">
      <span>{t('update')}</span>
      <button className="btn sm primary" onClick={() => useUpdateStore.getState().apply()}>
        {t('updateBtn')}
      </button>
    </div>
  );
}

function Loading() {
  return (
    <div style={{ display: 'grid', placeItems: 'center', height: '100%' }}>
      <Logo size={64} />
    </div>
  );
}

export default function App() {
  const route = useRouter((s) => s.route);
  const settingsLoaded = useAppStore((s) => s.settingsLoaded);
  const onboarded = useAppStore((s) => s.settings.onboarded);
  const full = route.name === 'play' || route.name === 'onboarding';

  useEffect(() => {
    if (settingsLoaded && !onboarded && route.name !== 'onboarding') navigate({ name: 'onboarding' }, { replace: true });
  }, [settingsLoaded, onboarded, route.name]);

  if (!settingsLoaded) return <Loading />;
  return (
    <div className={`app ${full ? 'full' : ''}`}>
      {!full && <Rail route={route} />}
      <main className="main" style={full ? { overflow: 'hidden' } : undefined}>
        <Suspense fallback={<Loading />}>
          <Screen route={route} />
        </Suspense>
      </main>
      {!full && <UpdateBanner />}
      <Toasts />
    </div>
  );
}
