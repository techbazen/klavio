import { Download, ExternalLink, FolderOpen, Search } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { Tr } from './strings';

/** Help on the "add song" start screen: where to find a song as a file, with a quick search. */
export function FindSongs({ t }: { t: Tr }) {
  const [q, setQ] = useState('');
  const query = q.trim();
  const open = (url: string) => window.open(url, '_blank', 'noopener');
  const steps: { icon: ReactNode; title: string; body: string }[] = [
    { icon: <Search size={20} />, title: t('find1T'), body: t('find1B') },
    { icon: <Download size={20} />, title: t('find2T'), body: t('find2B') },
    { icon: <FolderOpen size={20} />, title: t('find3T'), body: t('find3B') },
  ];
  return (
    <section className="ar-find card" aria-labelledby="ar-find-title">
      <h2 id="ar-find-title">{t('findTitle')}</h2>
      <p className="muted ar-find-lead">{t('findLead')}</p>
      <form
        className="ar-find-search"
        onSubmit={(e) => {
          e.preventDefault();
          if (query) open(`https://musescore.com/sheetmusic?text=${encodeURIComponent(`${query} piano`)}`);
        }}
      >
        <label className="sr-only" htmlFor="ar-find-q">
          {t('findLabel')}
        </label>
        <input id="ar-find-q" className="input" type="search" enterKeyHint="search" placeholder={t('findPh')} value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="submit" className="btn primary" disabled={!query}>
          <ExternalLink size={18} aria-hidden="true" />
          {t('findMuse')}
        </button>
        <button
          type="button"
          className="btn"
          disabled={!query}
          onClick={() => open(`https://www.google.com/search?q=${encodeURIComponent(`${query} piano midi`)}`)}
        >
          <ExternalLink size={18} aria-hidden="true" />
          {t('findWeb')}
        </button>
      </form>
      <ol className="ar-find-steps">
        {steps.map((s, i) => (
          <li key={i}>
            <span className="ar-find-num" aria-hidden="true">
              {i + 1}
            </span>
            <span className="ar-find-ico" aria-hidden="true">
              {s.icon}
            </span>
            <span className="ar-find-text">
              <strong>{s.title}</strong>
              <span className="muted">{s.body}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className="small muted ar-find-tip">{t('findTip')}</p>
    </section>
  );
}
