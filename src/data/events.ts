/**
 * Change notifications for the data layer. Every write (local, remote sync or another tab)
 * emits {table, id} so screens can refresh. Changes are forwarded to other tabs of the app via
 * BroadcastChannel when available.
 */
export type DataTable = 'songs' | 'progress' | 'sessions' | 'settings';
export type ChangeOrigin = 'local' | 'remote' | 'other-tab';

export interface DataChange {
  table: DataTable;
  /** Record id (song id for songs/progress, session id, 'settings' for settings). '*' = many/all. */
  id: string;
  origin: ChangeOrigin;
}

type Listener = (change: DataChange) => void;

const listeners = new Set<Listener>();
const CHANNEL_NAME = 'klavio-data';
let channel: BroadcastChannel | null | undefined;

function getChannel(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  channel = null;
  try {
    if (typeof BroadcastChannel !== 'undefined' && typeof window !== 'undefined') {
      const ch = new BroadcastChannel(CHANNEL_NAME);
      ch.onmessage = (ev: MessageEvent) => {
        const d = ev.data as Partial<DataChange> | null;
        if (d && typeof d.table === 'string' && typeof d.id === 'string') {
          dispatch({ table: d.table as DataTable, id: d.id, origin: 'other-tab' });
        }
      };
      channel = ch;
    }
  } catch {
    channel = null;
  }
  return channel;
}

function dispatch(change: DataChange): void {
  for (const l of [...listeners]) {
    try {
      l(change);
    } catch (e) {
      console.error('data change listener failed', e);
    }
  }
}

/** Subscribe to data changes. Returns an unsubscribe function. */
export function subscribe(cb: (change: DataChange) => void): () => void {
  getChannel();
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** Notify subscribers in this tab and (for local/remote origins) other tabs. */
export function emitChange(table: DataTable, id: string, origin: Exclude<ChangeOrigin, 'other-tab'> = 'local'): void {
  dispatch({ table, id, origin });
  const ch = getChannel();
  if (ch) {
    try {
      ch.postMessage({ table, id });
    } catch {
      // ignore: other tabs will refresh on their next query
    }
  }
}
