import { create } from 'zustand';

export type Route =
  | { name: 'home' }
  | { name: 'song'; id: string }
  | { name: 'play'; id: string }
  | { name: 'add' }
  | { name: 'edit'; id: string }
  | { name: 'progress' }
  | { name: 'settings' }
  | { name: 'onboarding' };

export function routeToHash(r: Route): string {
  switch (r.name) {
    case 'song':
    case 'play':
    case 'edit':
      return `#/${r.name}/${encodeURIComponent(r.id)}`;
    default:
      return `#/${r.name}`;
  }
}

export function hashToRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const [name, id] = parts;
  switch (name) {
    case 'song':
    case 'play':
    case 'edit':
      if (id) return { name, id: decodeURIComponent(id) } as Route;
      return { name: 'home' };
    case 'add':
    case 'progress':
    case 'settings':
    case 'onboarding':
      return { name } as Route;
    default:
      return { name: 'home' };
  }
}

interface RouterState {
  route: Route;
  navigate: (r: Route, opts?: { replace?: boolean }) => void;
  back: (fallback?: Route) => void;
}

let depth = 0;

export const useRouter = create<RouterState>((set) => ({
  route: typeof location !== 'undefined' ? hashToRoute(location.hash) : { name: 'home' },
  navigate: (r, opts) => {
    const h = routeToHash(r);
    try {
      if (opts?.replace) history.replaceState(null, '', h);
      else {
        history.pushState(null, '', h);
        depth++;
      }
    } catch {
      /* sandboxed frames may refuse history writes; in-memory route still works */
    }
    set({ route: r });
    const main = document.querySelector('.main');
    if (main) main.scrollTop = 0;
  },
  back: (fallback = { name: 'home' }) => {
    if (depth > 0) {
      depth--;
      try {
        history.back();
        return;
      } catch {
        /* fall through */
      }
    }
    useRouter.getState().navigate(fallback, { replace: true });
  },
}));

/**
 * A screen can veto leaving via the browser/Android back gesture (e.g. the Player pauses
 * instead of silently discarding an attempt). Return true to allow leaving.
 */
let leaveGuard: (() => boolean) | null = null;
export function setLeaveGuard(fn: (() => boolean) | null) {
  leaveGuard = fn;
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    const current = useRouter.getState().route;
    if (leaveGuard && !leaveGuard()) {
      try {
        history.pushState(null, '', routeToHash(current));
      } catch {
        /* ignore */
      }
      return;
    }
    depth = Math.max(0, depth - 1);
    useRouter.setState({ route: hashToRoute(location.hash) });
  });
}

export function navigate(r: Route, opts?: { replace?: boolean }) {
  useRouter.getState().navigate(r, opts);
}
