/**
 * Lazy Firebase bootstrap. The Firebase SDK is only loaded (dynamic import) when cloud features
 * are actually used, so the app shell never pays for it in local-only mode.
 *
 * Configuration, in order:
 *   1. Vite env: VITE_FIREBASE_API_KEY, VITE_FIREBASE_PROJECT_ID, VITE_FIREBASE_APP_ID,
 *      VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_STORAGE_BUCKET, VITE_FIREBASE_MESSAGING_SENDER_ID,
 *      VITE_FIREBASE_MEASUREMENT_ID  (VITE_FIREBASE_DISABLED=1 forces local-only mode)
 *   2. /__/firebase/init.json, served automatically by Firebase Hosting (short timeout). The last
 *      config it returned is kept in localStorage, so an app started offline (PWA) still finds it.
 *   3. otherwise null => local-only mode
 *
 * A null caused by a network failure or timeout is not final: it is not memoised, so a later
 * call (the sync start-up retries) tries again.
 */
import type { FirebaseApp, FirebaseOptions } from 'firebase/app';
import type { Auth, User } from 'firebase/auth';
import type { Firestore } from 'firebase/firestore';
import type { AuthUser } from './syncStatus';

export type { AuthUser } from './syncStatus';

export interface FirebaseHandles {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  authMod: typeof import('firebase/auth');
  fsMod: typeof import('firebase/firestore');
}

type Env = Record<string, string | boolean | undefined>;

const INIT_JSON_URL = '/__/firebase/init.json';

// ------------------------------------------------------------------ configuration

/** Config from Vite env variables, or null when incomplete. */
export function configFromEnv(env: Env): FirebaseOptions | null {
  const s = (k: string): string | undefined => {
    const v = env[k];
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
  };
  const apiKey = s('VITE_FIREBASE_API_KEY');
  const projectId = s('VITE_FIREBASE_PROJECT_ID');
  if (!apiKey || !projectId) return null;
  const cfg: FirebaseOptions = {
    apiKey,
    projectId,
    authDomain: s('VITE_FIREBASE_AUTH_DOMAIN') ?? `${projectId}.firebaseapp.com`,
  };
  const appId = s('VITE_FIREBASE_APP_ID');
  const bucket = s('VITE_FIREBASE_STORAGE_BUCKET');
  const sender = s('VITE_FIREBASE_MESSAGING_SENDER_ID');
  const measurement = s('VITE_FIREBASE_MEASUREMENT_ID');
  if (appId) cfg.appId = appId;
  if (bucket) cfg.storageBucket = bucket;
  if (sender) cfg.messagingSenderId = sender;
  if (measurement) cfg.measurementId = measurement;
  return cfg;
}

/** Validate an init.json payload from Firebase Hosting. */
export function configFromInitJson(json: unknown): FirebaseOptions | null {
  if (!json || typeof json !== 'object') return null;
  const j = json as Record<string, unknown>;
  if (typeof j.apiKey !== 'string' || !j.apiKey || typeof j.projectId !== 'string' || !j.projectId) return null;
  const cfg: FirebaseOptions = {
    apiKey: j.apiKey,
    projectId: j.projectId,
    authDomain: typeof j.authDomain === 'string' && j.authDomain ? j.authDomain : `${j.projectId}.firebaseapp.com`,
  };
  for (const k of ['appId', 'storageBucket', 'messagingSenderId', 'measurementId', 'databaseURL'] as const) {
    if (typeof j[k] === 'string' && j[k]) (cfg as Record<string, unknown>)[k] = j[k];
  }
  return cfg;
}

/** Persistence for the last config served by Firebase Hosting (see module doc). */
export interface ConfigCache {
  get(): FirebaseOptions | null;
  set(config: FirebaseOptions | null): void;
}

const CONFIG_CACHE_KEY = 'klavio:firebase-init';

/** localStorage-backed cache (browser only; every storage error is ignored). */
function browserConfigCache(): ConfigCache | null {
  if (typeof window === 'undefined') return null;
  let ls: Storage;
  try {
    ls = window.localStorage;
    if (!ls) return null;
  } catch {
    return null; // storage disabled (privacy mode / sandboxed iframe)
  }
  return {
    get() {
      try {
        const raw = ls.getItem(CONFIG_CACHE_KEY);
        return raw ? configFromInitJson(JSON.parse(raw)) : null;
      } catch {
        return null;
      }
    },
    set(config) {
      try {
        if (config) ls.setItem(CONFIG_CACHE_KEY, JSON.stringify(config));
        else ls.removeItem(CONFIG_CACHE_KEY);
      } catch {
        /* quota / privacy mode: the cache is only an optimisation */
      }
    },
  };
}

export interface ResolveConfigOptions {
  env?: Env;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  /** Whether fetching init.json makes sense (default: running in a browser over http(s)). */
  canFetch?: boolean;
  /** Where to keep the last init.json config (default: localStorage in browsers; null = none). */
  cache?: ConfigCache | null;
}

export interface ConfigResolution {
  config: FirebaseOptions | null;
  /**
   * False when the answer may change on a later attempt: init.json could not be loaded because
   * of a network error, a timeout or a server error, and no cached copy was available.
   */
  final: boolean;
}

/** Resolve the Firebase config (see module doc) and whether the answer is final. Never throws. */
export async function resolveFirebaseConfigDetailed(opts: ResolveConfigOptions = {}): Promise<ConfigResolution> {
  const env = opts.env ?? ((import.meta as unknown as { env?: Env }).env ?? {});
  const disabled = env.VITE_FIREBASE_DISABLED;
  if (disabled === '1' || disabled === 'true' || disabled === true) return { config: null, final: true };
  const fromEnv = configFromEnv(env);
  if (fromEnv) return { config: fromEnv, final: true };

  const canFetch =
    opts.canFetch ??
    (typeof window !== 'undefined' && typeof location !== 'undefined' && /^https?:$/.test(location.protocol));
  const fetchFn = opts.fetchFn ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : undefined);
  if (!canFetch || !fetchFn) return { config: null, final: true };
  const cache = opts.cache === undefined ? browserConfigCache() : opts.cache;

  /** init.json could not be loaded right now: use the cached copy, else report "try again". */
  const unavailable = (): ConfigResolution => {
    const cached = cache?.get() ?? null;
    return cached ? { config: cached, final: true } : { config: null, final: false };
  };
  /** The host answered definitively (no Firebase Hosting here). */
  const absent = (): ConfigResolution => {
    cache?.set(null);
    return { config: null, final: true };
  };

  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutMs = opts.timeoutMs ?? 2500;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const timeout = new Promise<ConfigResolution>((resolve) => {
      timer = setTimeout(() => {
        ctrl?.abort();
        resolve(unavailable());
      }, timeoutMs);
    });
    const load = (async (): Promise<ConfigResolution> => {
      const res = await fetchFn(INIT_JSON_URL, { signal: ctrl?.signal, cache: 'no-cache', credentials: 'same-origin' });
      if (!res.ok) {
        // 5xx (or an opaque failure) may be temporary; 4xx means there is no config here.
        const status = typeof res.status === 'number' ? res.status : 0;
        return status >= 500 || status === 0 ? unavailable() : absent();
      }
      const type = res.headers.get('content-type') ?? '';
      // The SPA fallback (dev server, other hosts) answers with index.html: not a config.
      if (!type.includes('json')) return absent();
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        return unavailable(); // truncated/corrupt response
      }
      const config = configFromInitJson(body);
      if (!config) return absent();
      cache?.set(config);
      return { config, final: true };
    })();
    return await Promise.race([load, timeout]);
  } catch {
    return unavailable(); // network error (offline, DNS, aborted)
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Resolve the Firebase config (see module doc), or null for local-only mode. Never throws. */
export async function resolveFirebaseConfig(opts: ResolveConfigOptions = {}): Promise<FirebaseOptions | null> {
  return (await resolveFirebaseConfigDetailed(opts)).config;
}

let configPromise: Promise<ConfigResolution> | null = null;

/** Memoised resolveFirebaseConfigDetailed() for the running app (non-final answers are retried). */
export function getFirebaseConfigResolution(): Promise<ConfigResolution> {
  if (!configPromise) {
    const p = resolveFirebaseConfigDetailed().then((r) => {
      if (!r.final && configPromise === p) configPromise = null;
      return r;
    });
    configPromise = p;
  }
  return configPromise;
}

/** Memoised config for the running app (null = local-only, at least for now). */
export async function getFirebaseConfig(): Promise<FirebaseOptions | null> {
  return (await getFirebaseConfigResolution()).config;
}

// ------------------------------------------------------------------ auth state

const authListeners = new Set<(u: AuthUser | null) => void>();
/** undefined = not known yet. */
let lastUser: AuthUser | null | undefined;

export function toAuthUser(u: User | null): AuthUser | null {
  if (!u) return null;
  return {
    uid: u.uid,
    isAnonymous: u.isAnonymous,
    displayName: u.displayName ?? null,
    email: u.email ?? null,
    photoURL: u.photoURL ?? null,
  };
}

function sameUser(a: AuthUser | null | undefined, b: AuthUser | null): boolean {
  if (a === undefined) return false;
  if (!a || !b) return a === b;
  return a.uid === b.uid && a.isAnonymous === b.isAnonymous && a.displayName === b.displayName && a.email === b.email && a.photoURL === b.photoURL;
}

function emitAuth(u: AuthUser | null): void {
  if (sameUser(lastUser, u)) return;
  lastUser = u;
  for (const l of [...authListeners]) {
    try {
      l(u);
    } catch (e) {
      console.error('auth listener failed', e);
    }
  }
}

/**
 * Observe the signed-in user ({uid, isAnonymous, displayName, email, photoURL} | null).
 * Starts Firebase lazily. In local-only mode the callback receives null once.
 */
export function onAuth(cb: (u: AuthUser | null) => void): () => void {
  authListeners.add(cb);
  if (lastUser !== undefined) {
    try {
      cb(lastUser);
    } catch (e) {
      console.error('auth listener failed', e);
    }
  }
  void initFirebase().catch(() => undefined);
  return () => {
    authListeners.delete(cb);
  };
}

// ------------------------------------------------------------------ init

let initPromise: Promise<FirebaseHandles | null> | null = null;
let handlesRef: FirebaseHandles | null = null;

/**
 * Initialise Firebase app, auth and Firestore (once). Resolves null in local-only mode. Failures
 * and "config temporarily unavailable" are not memoised, so a later call tries again.
 */
export function initFirebase(): Promise<FirebaseHandles | null> {
  if (!initPromise) {
    const p: Promise<FirebaseHandles | null> = doInit().then(
      (r) => {
        if (r.retryable && initPromise === p) initPromise = null;
        return r.handles;
      },
      (e: unknown) => {
        if (initPromise === p) initPromise = null; // e.g. SDK chunk failed to load while offline
        throw e;
      },
    );
    initPromise = p;
  }
  return initPromise;
}

async function doInit(): Promise<{ handles: FirebaseHandles | null; retryable: boolean }> {
  const { config, final } = await getFirebaseConfigResolution();
  if (!config) {
    emitAuth(null);
    return { handles: null, retryable: !final };
  }
  const [appMod, authMod, fsMod] = await Promise.all([
    import('firebase/app'),
    import('firebase/auth'),
    import('firebase/firestore'),
  ]);
  const app = appMod.getApps()[0] ?? appMod.initializeApp(config);

  let auth: Auth;
  try {
    auth = authMod.initializeAuth(app, {
      persistence: [authMod.indexedDBLocalPersistence, authMod.browserLocalPersistence],
      popupRedirectResolver: authMod.browserPopupRedirectResolver,
    });
  } catch {
    auth = authMod.getAuth(app); // already initialised (e.g. hot reload)
  }
  try {
    authMod.useDeviceLanguage(auth);
  } catch {
    /* cosmetic only */
  }

  let db: Firestore;
  try {
    db = fsMod.initializeFirestore(app, {
      localCache: fsMod.persistentLocalCache({ tabManager: fsMod.persistentMultipleTabManager() }),
      ignoreUndefinedProperties: true,
    });
  } catch {
    db = fsMod.getFirestore(app);
  }

  const handles: FirebaseHandles = { app, auth, db, authMod, fsMod };
  handlesRef = handles;
  authMod.onIdTokenChanged(
    auth,
    (u) => emitAuth(toAuthUser(u)),
    (e) => console.warn('auth state error', e),
  );
  // Complete a sign-in/link that fell back to a full-page redirect.
  void completeRedirect(handles);
  return { handles, retryable: false };
}

async function completeRedirect(h: FirebaseHandles): Promise<void> {
  try {
    const res = await h.authMod.getRedirectResult(h.auth);
    if (res?.user) emitAuth(toAuthUser(res.user));
  } catch (e) {
    try {
      await handleExistingAccount(h, e);
    } catch (err) {
      console.warn('Google sign-in (redirect) failed', err);
    }
  }
}

/** Resolves when the persisted auth state has been restored. */
export async function authReady(): Promise<void> {
  const h = await initFirebase();
  if (h) await h.auth.authStateReady();
}

/** Current user (null if signed out or Firebase not initialised yet). */
export function currentUser(): AuthUser | null {
  if (handlesRef) return toAuthUser(handlesRef.auth.currentUser);
  return lastUser ?? null;
}

/** Sign in anonymously when nobody is signed in (first cloud use). */
export async function signInAnonymouslyIfNeeded(): Promise<AuthUser | null> {
  const h = await initFirebase();
  if (!h) return null;
  await h.auth.authStateReady();
  if (h.auth.currentUser) return toAuthUser(h.auth.currentUser);
  const cred = await h.authMod.signInAnonymously(h.auth);
  const u = toAuthUser(cred.user);
  emitAuth(u);
  return u;
}

function authCode(e: unknown): string {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : '';
}

const POPUP_UNAVAILABLE = new Set([
  'auth/popup-blocked',
  'auth/operation-not-supported-in-this-environment',
]);
const USER_CANCELLED = new Set(['auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/user-cancelled']);

/**
 * The Google account already has a Firebase user: sign into it instead. The sync engine sees
 * the new uid and merges the local data (which still holds the anonymous account's data).
 * Rethrows anything else.
 */
async function handleExistingAccount(h: FirebaseHandles, e: unknown): Promise<AuthUser | null> {
  const code = authCode(e);
  if (code !== 'auth/credential-already-in-use' && code !== 'auth/email-already-in-use') throw e;
  const cred = h.authMod.GoogleAuthProvider.credentialFromError(e as Parameters<typeof h.authMod.GoogleAuthProvider.credentialFromError>[0]);
  if (!cred) throw e;
  const res = await h.authMod.signInWithCredential(h.auth, cred);
  const u = toAuthUser(res.user);
  emitAuth(u);
  return u;
}

/**
 * Sign in with Google. Anonymous users are upgraded by linking (same uid, data kept). Uses a
 * popup, falling back to a full-page redirect when popups are unavailable (then resolves null
 * and the app reloads after sign-in). Resolves null when the user closes the popup.
 */
export async function signInWithGoogle(): Promise<AuthUser | null> {
  const h = await initFirebase();
  if (!h) throw new Error('Cloud sync is not configured for this app');
  const { authMod, auth } = h;
  await auth.authStateReady();
  const provider = new authMod.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const current = auth.currentUser;

  try {
    if (current?.isAnonymous) {
      const res = await authMod.linkWithPopup(current, provider);
      // Linking keeps the uid, so onAuthStateChanged does not fire: publish the upgrade ourselves.
      await res.user.reload().catch(() => undefined);
      const u = toAuthUser(auth.currentUser ?? res.user);
      emitAuth(u);
      return u;
    }
    const res = await authMod.signInWithPopup(auth, provider);
    const u = toAuthUser(res.user);
    emitAuth(u);
    return u;
  } catch (e) {
    const code = authCode(e);
    if (USER_CANCELLED.has(code)) return null;
    if (code === 'auth/provider-already-linked') {
      const u = toAuthUser(auth.currentUser);
      emitAuth(u);
      return u;
    }
    if (POPUP_UNAVAILABLE.has(code)) {
      if (current?.isAnonymous) await authMod.linkWithRedirect(current, provider);
      else await authMod.signInWithRedirect(auth, provider);
      return null; // navigates away
    }
    return handleExistingAccount(h, e);
  }
}

/** Sign out (local data is kept on the device). */
export async function signOut(): Promise<void> {
  const h = await initFirebase();
  if (!h) return;
  await h.authMod.signOut(h.auth);
  emitAuth(null);
}
