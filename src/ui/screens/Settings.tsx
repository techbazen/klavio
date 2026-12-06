import { ChevronLeft, ChevronRight, Cloud, Eye, Info, Languages, Piano, Target, Volume2 } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useAppStore } from '../appStore';
import { useSyncStatus } from '../data';
import { useStrings } from '../i18n';
import { flushSettings } from './settings/persist';
import { AboutSection, APP_VERSION } from './settings/sections/AboutSection';
import { AccountSection } from './settings/sections/AccountSection';
import { DisplaySection } from './settings/sections/DisplaySection';
import { GoalsSection } from './settings/sections/GoalsSection';
import { InputSection } from './settings/sections/InputSection';
import { LanguageSection } from './settings/sections/LanguageSection';
import { SoundSection } from './settings/sections/SoundSection';
import { S } from './settings/strings';
import './settings/settings.css';

type SectionId = 'input' | 'display' | 'sound' | 'goals' | 'account' | 'language' | 'about';
const SECTIONS: SectionId[] = ['input', 'display', 'sound', 'goals', 'account', 'language', 'about'];
const LAST_KEY = 'klavio.settings.section';
const WIDE = '(min-width: 900px)';

function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return match;
}

function readLast(): SectionId {
  try {
    const v = sessionStorage.getItem(LAST_KEY);
    return SECTIONS.includes(v as SectionId) ? (v as SectionId) : 'input';
  } catch {
    return 'input';
  }
}

const ICONS: Record<SectionId, { icon: ReactNode; color: string }> = {
  input: { icon: <Piano size={20} />, color: 'var(--felt)' },
  display: { icon: <Eye size={20} />, color: 'var(--left-deep)' },
  sound: { icon: <Volume2 size={20} />, color: 'var(--brass-deep)' },
  goals: { icon: <Target size={20} />, color: 'var(--right-deep)' },
  account: { icon: <Cloud size={20} />, color: '#5b4bb7' },
  language: { icon: <Languages size={20} />, color: '#0f7f86' },
  about: { icon: <Info size={20} />, color: 'var(--ink-2)' },
};

export default function Settings() {
  const t = useStrings(S);
  const s = useAppStore((st) => st.settings);
  const sync = useSyncStatus();
  const wide = useMedia(WIDE);
  const [section, setSection] = useState<SectionId>(readLast);
  // On narrow screens the list and the content are separate "pages".
  const [detail, setDetail] = useState(false);
  const headingId = useId();
  const paneRef = useRef<HTMLElement>(null);

  useEffect(() => () => void flushSettings(), []);

  const open = (id: SectionId) => {
    setSection(id);
    setDetail(true);
    try {
      sessionStorage.setItem(LAST_KEY, id);
    } catch {
      /* private mode */
    }
    if (!wide) document.querySelector('.main')?.scrollTo({ top: 0 });
    requestAnimationFrame(() => paneRef.current?.focus({ preventScroll: true }));
  };

  const modeSub: Record<typeof s.inputMode, string> = { midi: t('subMidi'), mic: t('subMic'), touch: t('subTouch'), free: t('subFree'), auto: t('subAuto') };
  const syncSub =
    sync.state === 'synced'
      ? t('subSynced')
      : sync.state === 'syncing'
        ? t('subSyncing')
        : sync.state === 'error'
          ? t('subError')
          : sync.state === 'signed-out'
            ? t('subSignedOut')
            : t('subLocal');
  const items: Record<SectionId, { label: string; sub: string }> = {
    input: { label: t('navInput'), sub: modeSub[s.inputMode] },
    display: { label: t('navDisplay'), sub: s.defaultView === 'waterfall' ? t('viewWaterfall') : s.defaultView === 'staff' ? t('viewStaff') : t('viewSplit') },
    sound: { label: t('navSound'), sub: t('subVolume', { n: Math.round(s.masterVolume * 100) }) },
    goals: { label: t('navGoals'), sub: t('subGoal', { n: s.dailyGoalMin }) },
    account: { label: t('navAccount'), sub: syncSub },
    language: { label: t('navLanguage'), sub: s.language === 'nl' ? t('langNl') : t('langEn') },
    about: { label: t('navAbout'), sub: t('subVersion', { v: APP_VERSION }) },
  };

  const showList = wide || !detail;
  const showPane = wide || detail;

  let pane: ReactNode = null;
  switch (section) {
    case 'input':
      pane = <InputSection headingId={headingId} />;
      break;
    case 'display':
      pane = <DisplaySection headingId={headingId} />;
      break;
    case 'sound':
      pane = <SoundSection headingId={headingId} />;
      break;
    case 'goals':
      pane = <GoalsSection headingId={headingId} />;
      break;
    case 'account':
      pane = <AccountSection headingId={headingId} />;
      break;
    case 'language':
      pane = <LanguageSection headingId={headingId} />;
      break;
    case 'about':
      pane = <AboutSection headingId={headingId} />;
      break;
  }

  return (
    <div className={`page st-page ${s.reduceMotion ? 'st-rm' : ''}`}>
      {showList && (
        <header className="page-head">
          <div>
            <h1>{t('title')}</h1>
            <p className="muted" style={{ marginTop: 6 }}>
              {t('sub')}
            </p>
          </div>
        </header>
      )}
      <div className={`st-layout ${wide ? 'wide' : 'narrow'}`}>
        {showList && (
          <nav className="st-nav card" aria-label={t('navLabel')}>
            {SECTIONS.map((id) => {
              const active = wide && section === id;
              return (
                <button key={id} type="button" className="st-nav-item" aria-current={active ? 'page' : undefined} onClick={() => open(id)}>
                  <span className="st-nav-ico" style={{ background: ICONS[id].color }} aria-hidden="true">
                    {ICONS[id].icon}
                  </span>
                  <span className="st-nav-text">
                    <span className="st-nav-label">{items[id].label}</span>
                    <span className="st-nav-sub">{items[id].sub}</span>
                  </span>
                  {!wide && <ChevronRight size={20} className="st-nav-chev" aria-hidden="true" />}
                </button>
              );
            })}
          </nav>
        )}
        {showPane && (
          <section className="st-pane" ref={paneRef} tabIndex={-1} aria-labelledby={headingId} key={section}>
            {!wide && (
              <button type="button" className="btn ghost st-back" onClick={() => setDetail(false)}>
                <ChevronLeft size={22} />
                {t('back')}
              </button>
            )}
            {pane}
          </section>
        )}
      </div>
    </div>
  );
}
