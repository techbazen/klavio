import { ArrowDownAZ, Clock, Gauge, Heart, Library as LibraryIcon, Music, Plus, Search, SearchX, Trophy, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLang, useStrings } from '../../i18n';
import { navigate } from '../../router';
import { useLibraryView, type LibFilter, type LibSort } from './homeStore';
import { MASTERED, searchable, type SongInsight } from './insights';
import { SongCard, SongCardSkeleton } from './SongCard';
import './home.css';

const STR = {
  nl: {
    title: 'Mijn nummers',
    count1: '1 nummer',
    countN: '{n} nummers',
    all: 'Alle',
    active: 'Bezig',
    learned: 'Geleerd',
    favorites: 'Favorieten',
    imports: 'Mijn imports',
    builtin: 'Ingebouwd',
    filters: 'Filter nummers',
    search: 'Zoek een nummer',
    searchAria: 'Zoek op titel of artiest',
    clear: 'Zoekopdracht wissen',
    sortLabel: 'Sorteer',
    recent: 'Recent',
    az: 'A-Z',
    difficulty: 'Moeilijkheid',
    add: 'Nummer toevoegen',
    emptyAllT: 'Nog geen nummers',
    emptyAllS: 'Voeg je eerste nummer toe: een MIDI-, MusicXML- of ABC-bestand, of speel het zelf in.',
    emptyActiveT: 'Nog niets in uitvoering',
    emptyActiveS: 'Start een nummer en je ziet het hier terug, klaar om verder te gaan.',
    emptyLearnedT: 'Nog geen nummers geleerd',
    emptyLearnedS: 'Speel een nummer helemaal door met beide handen en het verschijnt hier. Je komt er wel!',
    emptyFavT: 'Nog geen favorieten',
    emptyFavS: 'Tik op het hartje bij een nummer om het hier te bewaren.',
    emptyImportsT: 'Nog geen eigen nummers',
    emptyImportsS: 'Het leukste leer je met muziek die je zelf kiest. Voeg je favoriete nummer toe.',
    emptyBuiltinT: 'Geen ingebouwde nummers',
    emptyBuiltinS: 'De meegeleverde nummers zijn nog niet geladen. Probeer het zo nog eens.',
    noResultsT: 'Niets gevonden voor “{q}”',
    noResultsS: 'Probeer een andere titel of artiest.',
    browseAll: 'Toon alle nummers',
    startSong: 'Kies een nummer',
  },
  en: {
    title: 'My songs',
    count1: '1 song',
    countN: '{n} songs',
    all: 'All',
    active: 'In progress',
    learned: 'Learned',
    favorites: 'Favourites',
    imports: 'My imports',
    builtin: 'Built-in',
    filters: 'Filter songs',
    search: 'Search songs',
    searchAria: 'Search by title or artist',
    clear: 'Clear search',
    sortLabel: 'Sort',
    recent: 'Recent',
    az: 'A-Z',
    difficulty: 'Difficulty',
    add: 'Add song',
    emptyAllT: 'No songs yet',
    emptyAllS: 'Add your first song: a MIDI, MusicXML or ABC file, or record it yourself.',
    emptyActiveT: 'Nothing in progress yet',
    emptyActiveS: 'Start a song and it will show up here, ready to continue.',
    emptyLearnedT: 'No songs learned yet',
    emptyLearnedS: 'Play a song all the way through with both hands and it shows up here. You’ll get there!',
    emptyFavT: 'No favourites yet',
    emptyFavS: 'Tap the heart on a song to keep it here.',
    emptyImportsT: 'No songs of your own yet',
    emptyImportsS: 'Music you choose yourself is the most fun to learn. Add your favourite song.',
    emptyBuiltinT: 'No built-in songs',
    emptyBuiltinS: 'The included songs haven’t loaded yet. Try again in a moment.',
    noResultsT: 'Nothing found for “{q}”',
    noResultsS: 'Try another title or artist.',
    browseAll: 'Show all songs',
    startSong: 'Pick a song',
  },
};

const FILTERS: LibFilter[] = ['all', 'active', 'learned', 'favorites', 'imports', 'builtin'];

function matchesFilter(i: SongInsight, f: LibFilter, fav: boolean): boolean {
  switch (f) {
    case 'all':
      return true;
    case 'active':
      return i.started && i.mastery < MASTERED;
    case 'learned':
      return i.mastery >= MASTERED;
    case 'favorites':
      return fav;
    case 'imports':
      return i.song.source !== 'builtin';
    case 'builtin':
      return i.song.source === 'builtin';
  }
}

export function Library({
  insights,
  isFavorite,
  onToggleFavorite,
}: {
  insights: SongInsight[] | undefined;
  isFavorite: (songId: string) => boolean;
  onToggleFavorite: (songId: string) => void;
}) {
  const t = useStrings(STR);
  const lang = useLang();
  const { filter, sort, query, setFilter, setSort, setQuery } = useLibraryView();

  const counts = useMemo(() => {
    const c: Record<LibFilter, number> = { all: 0, active: 0, learned: 0, favorites: 0, imports: 0, builtin: 0 };
    for (const i of insights ?? []) for (const f of FILTERS) if (matchesFilter(i, f, isFavorite(i.song.id))) c[f]++;
    return c;
  }, [insights, isFavorite]);

  const visible = useMemo(() => {
    if (!insights) return undefined;
    const q = searchable(query.trim());
    const list = insights.filter(
      (i) => matchesFilter(i, filter, isFavorite(i.song.id)) && (!q || searchable(`${i.song.title} ${i.song.artist ?? ''}`).includes(q)),
    );
    const collator = new Intl.Collator(lang, { sensitivity: 'base', numeric: true });
    list.sort((a, b) => {
      if (sort === 'az') return collator.compare(a.song.title, b.song.title);
      if (sort === 'difficulty') return a.song.difficulty - b.song.difficulty || collator.compare(a.song.title, b.song.title);
      return b.lastPlayedAt - a.lastPlayedAt || b.song.createdAt - a.song.createdAt || collator.compare(a.song.title, b.song.title);
    });
    return list;
  }, [insights, filter, sort, query, lang, isFavorite]);

  const sortOptions: { value: LibSort; label: string; icon: ReactNode }[] = [
    { value: 'recent', label: t('recent'), icon: <Clock size={16} aria-hidden="true" /> },
    { value: 'az', label: t('az'), icon: <ArrowDownAZ size={16} aria-hidden="true" /> },
    { value: 'difficulty', label: t('difficulty'), icon: <Gauge size={16} aria-hidden="true" /> },
  ];

  const total = insights?.length ?? 0;
  const { ref: chipsRef, edges } = useScrollEdges<HTMLDivElement>();

  return (
    <section className="hm-lib" aria-labelledby="hm-lib-title">
      <div className="hm-lib-head">
        <div className="row" style={{ gap: 10, alignItems: 'baseline' }}>
          <h2 id="hm-lib-title">{t('title')}</h2>
          {insights && <span className="muted small num">{total === 1 ? t('count1') : t('countN', { n: total })}</span>}
        </div>
        <div className="hm-lib-tools">
          <label className="hm-search">
            <Search size={20} aria-hidden="true" className="hm-search-icon" />
            <input
              className="input"
              type="search"
              inputMode="search"
              enterKeyHint="search"
              placeholder={t('search')}
              aria-label={t('searchAria')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
            />
            {query && (
              <button type="button" className="hm-search-clear" aria-label={t('clear')} onClick={() => setQuery('')}>
                <X size={18} aria-hidden="true" />
              </button>
            )}
          </label>
          <div className="seg hm-sort" role="group" aria-label={t('sortLabel')}>
            {sortOptions.map((o) => (
              <button key={o.value} type="button" aria-pressed={sort === o.value} onClick={() => setSort(o.value)}>
                {o.icon}
                <span className="hm-sort-label">{o.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div ref={chipsRef} className={`chips hm-chips ${edges.start ? 'more-start' : ''} ${edges.end ? 'more-end' : ''}`} role="group" aria-label={t('filters')}>
        {FILTERS.map((f) => (
          <button key={f} type="button" className="chip" aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {t(f)}
            {insights && <span className="hm-chip-count num">{counts[f]}</span>}
          </button>
        ))}
      </div>

      {!visible ? (
        <div className="grid songs hm-grid">
          {Array.from({ length: 8 }, (_, i) => (
            <SongCardSkeleton key={i} />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <LibraryEmpty filter={filter} query={query.trim()} onClearQuery={() => setQuery('')} onShowAll={() => setFilter('all')} />
      ) : (
        <div className="grid songs hm-grid">
          {visible.map((i, idx) => (
            <SongCard
              key={i.song.id}
              insight={i}
              index={idx}
              favorite={isFavorite(i.song.id)}
              onToggleFavorite={() => onToggleFavorite(i.song.id)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

/** Which ends of a horizontal scroller have hidden content (drives the edge fades). */
function useScrollEdges<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const start = el.scrollLeft > 2;
      const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
      setEdges((p) => (p.start === start && p.end === end ? p : { start, end }));
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    ro?.observe(el);
    // chips grow when their counts appear
    for (const child of Array.from(el.children)) ro?.observe(child);
    return () => {
      el.removeEventListener('scroll', update);
      ro?.disconnect();
    };
  }, []);
  return { ref, edges };
}

function LibraryEmpty({
  filter,
  query,
  onClearQuery,
  onShowAll,
}: {
  filter: LibFilter;
  query: string;
  onClearQuery: () => void;
  onShowAll: () => void;
}) {
  const t = useStrings(STR);
  const addBtn = (
    <button type="button" className="btn primary" onClick={() => navigate({ name: 'add' })}>
      <Plus size={20} aria-hidden="true" />
      {t('add')}
    </button>
  );
  const allBtn = (
    <button type="button" className="btn" onClick={onShowAll}>
      {t('startSong')}
    </button>
  );

  if (query) {
    return (
      <EmptyState icon={<SearchX size={34} />} title={t('noResultsT', { q: query })} text={t('noResultsS')}>
        <button type="button" className="btn" onClick={onClearQuery}>
          <X size={18} aria-hidden="true" />
          {t('clear')}
        </button>
      </EmptyState>
    );
  }
  switch (filter) {
    case 'active':
      return <EmptyState icon={<Music size={34} />} title={t('emptyActiveT')} text={t('emptyActiveS')}>{allBtn}</EmptyState>;
    case 'learned':
      return <EmptyState tone="brass" icon={<Trophy size={34} />} title={t('emptyLearnedT')} text={t('emptyLearnedS')}>{allBtn}</EmptyState>;
    case 'favorites':
      return <EmptyState tone="felt" icon={<Heart size={34} />} title={t('emptyFavT')} text={t('emptyFavS')}>{allBtn}</EmptyState>;
    case 'imports':
      return <EmptyState tone="felt" icon={<Plus size={34} />} title={t('emptyImportsT')} text={t('emptyImportsS')}>{addBtn}</EmptyState>;
    case 'builtin':
      return (
        <EmptyState icon={<LibraryIcon size={34} />} title={t('emptyBuiltinT')} text={t('emptyBuiltinS')}>
          <button type="button" className="btn" onClick={onShowAll}>
            {t('browseAll')}
          </button>
        </EmptyState>
      );
    default:
      return <EmptyState tone="felt" icon={<Music size={34} />} title={t('emptyAllT')} text={t('emptyAllS')}>{addBtn}</EmptyState>;
  }
}

export function EmptyState({
  icon,
  title,
  text,
  tone,
  children,
}: {
  icon: ReactNode;
  title: string;
  text: string;
  tone?: 'felt' | 'brass';
  children?: ReactNode;
}) {
  return (
    <div className="empty hm-empty">
      <span className={`hm-empty-icon ${tone ?? ''}`} aria-hidden="true">
        {icon}
      </span>
      <h3>{title}</h3>
      <p>{text}</p>
      {children && <div className="row" style={{ justifyContent: 'center', marginTop: 6 }}>{children}</div>}
    </div>
  );
}
