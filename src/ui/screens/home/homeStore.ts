import { create } from 'zustand';

export type LibFilter = 'all' | 'active' | 'learned' | 'favorites' | 'imports' | 'builtin';
export type LibSort = 'recent' | 'az' | 'difficulty';

interface LibraryViewState {
  filter: LibFilter;
  sort: LibSort;
  query: string;
  setFilter: (f: LibFilter) => void;
  setSort: (s: LibSort) => void;
  setQuery: (q: string) => void;
}

const SORT_KEY = 'klavio.librarySort';

function initialSort(): LibSort {
  try {
    const v = localStorage.getItem(SORT_KEY);
    if (v === 'recent' || v === 'az' || v === 'difficulty') return v;
  } catch {
    /* storage unavailable */
  }
  return 'recent';
}

/** Library filter/sort/search survive navigating to a song and back (sort also across visits). */
export const useLibraryView = create<LibraryViewState>((set) => ({
  filter: 'all',
  sort: initialSort(),
  query: '',
  setFilter: (filter) => set({ filter }),
  setSort: (sort) => {
    try {
      localStorage.setItem(SORT_KEY, sort);
    } catch {
      /* storage unavailable */
    }
    set({ sort });
  },
  setQuery: (query) => set({ query }),
}));
