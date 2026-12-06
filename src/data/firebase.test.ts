import { describe, expect, it, vi } from 'vitest';
import { configFromEnv, configFromInitJson, resolveFirebaseConfig, resolveFirebaseConfigDetailed, toAuthUser, type ConfigCache } from './firebase';

const json = (body: unknown, type = 'application/json') =>
  ({ ok: true, headers: new Headers({ 'content-type': type }), json: async () => body }) as unknown as Response;

describe('Firebase configuration', () => {
  it('reads Vite env variables and derives the auth domain', () => {
    expect(configFromEnv({ VITE_FIREBASE_API_KEY: 'k', VITE_FIREBASE_PROJECT_ID: 'p', VITE_FIREBASE_APP_ID: 'a' })).toEqual({
      apiKey: 'k',
      projectId: 'p',
      appId: 'a',
      authDomain: 'p.firebaseapp.com',
    });
    expect(configFromEnv({ VITE_FIREBASE_API_KEY: 'k' })).toBeNull();
    expect(configFromEnv({ VITE_FIREBASE_API_KEY: ' ', VITE_FIREBASE_PROJECT_ID: 'p' })).toBeNull();
  });

  it('validates init.json', () => {
    expect(configFromInitJson({ apiKey: 'k', projectId: 'p', authDomain: 'p.web.app', appId: 'x', bogus: 1 })).toEqual({
      apiKey: 'k',
      projectId: 'p',
      authDomain: 'p.web.app',
      appId: 'x',
    });
    expect(configFromInitJson({ apiKey: 'k' })).toBeNull();
    expect(configFromInitJson('<html>')).toBeNull();
  });

  it('prefers env over init.json', async () => {
    const fetchFn = vi.fn();
    const cfg = await resolveFirebaseConfig({ env: { VITE_FIREBASE_API_KEY: 'k', VITE_FIREBASE_PROJECT_ID: 'p' }, fetchFn, canFetch: true });
    expect(cfg?.projectId).toBe('p');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('falls back to Firebase Hosting init.json', async () => {
    const fetchFn = vi.fn(async () => json({ apiKey: 'k2', projectId: 'hosted' }));
    const cfg = await resolveFirebaseConfig({ env: {}, fetchFn, canFetch: true });
    expect(cfg).toMatchObject({ apiKey: 'k2', projectId: 'hosted', authDomain: 'hosted.firebaseapp.com' });
    expect(fetchFn).toHaveBeenCalledWith('/__/firebase/init.json', expect.objectContaining({ cache: 'no-cache' }));
  });

  it('returns null (local-only) for SPA fallbacks, errors, timeouts or when disabled', async () => {
    expect(await resolveFirebaseConfig({ env: {}, fetchFn: async () => json('<!doctype html>', 'text/html'), canFetch: true })).toBeNull();
    expect(await resolveFirebaseConfig({ env: {}, fetchFn: async () => ({ ok: false }) as Response, canFetch: true })).toBeNull();
    expect(
      await resolveFirebaseConfig({
        env: {},
        fetchFn: async () => {
          throw new TypeError('network');
        },
        canFetch: true,
      }),
    ).toBeNull();
    const t0 = Date.now();
    expect(await resolveFirebaseConfig({ env: {}, fetchFn: () => new Promise<Response>(() => undefined), canFetch: true, timeoutMs: 50 })).toBeNull();
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(await resolveFirebaseConfig({ env: { VITE_FIREBASE_DISABLED: '1', VITE_FIREBASE_API_KEY: 'k', VITE_FIREBASE_PROJECT_ID: 'p' } })).toBeNull();
    expect(await resolveFirebaseConfig({ env: {}, fetchFn: vi.fn(), canFetch: false })).toBeNull();
  });

  it('maps Firebase users to plain auth info', () => {
    expect(toAuthUser(null)).toBeNull();
    expect(
      toAuthUser({ uid: 'u', isAnonymous: false, displayName: 'Ann', email: 'a@x.nl', photoURL: null } as never),
    ).toEqual({ uid: 'u', isAnonymous: false, displayName: 'Ann', email: 'a@x.nl', photoURL: null });
  });

  it('marks network failures as retryable and uses the cached Hosting config offline', async () => {
    let stored: unknown = null;
    const cache: ConfigCache = {
      get: () => (stored ? configFromInitJson(stored) : null),
      set: (c) => {
        stored = c;
      },
    };
    const offline = async (): Promise<Response> => {
      throw new TypeError('Failed to fetch');
    };
    // never loaded before: nothing to fall back on, but the answer is not final
    expect(await resolveFirebaseConfigDetailed({ env: {}, fetchFn: offline, canFetch: true, cache })).toEqual({ config: null, final: false });
    expect(
      await resolveFirebaseConfigDetailed({ env: {}, fetchFn: () => new Promise<Response>(() => undefined), canFetch: true, timeoutMs: 20, cache }),
    ).toEqual({ config: null, final: false });
    expect(
      await resolveFirebaseConfigDetailed({ env: {}, fetchFn: async () => ({ ok: false, status: 503 }) as Response, canFetch: true, cache }),
    ).toEqual({ config: null, final: false });

    // a successful load is remembered ...
    const online = await resolveFirebaseConfigDetailed({ env: {}, fetchFn: async () => json({ apiKey: 'k', projectId: 'p' }), canFetch: true, cache });
    expect(online).toMatchObject({ config: { projectId: 'p' }, final: true });
    // ... and used when the app starts offline
    expect(await resolveFirebaseConfigDetailed({ env: {}, fetchFn: offline, canFetch: true, cache })).toMatchObject({ config: { projectId: 'p' }, final: true });

    // a host that definitely has no Firebase Hosting clears the cache
    expect(await resolveFirebaseConfigDetailed({ env: {}, fetchFn: async () => json('<html>', 'text/html'), canFetch: true, cache })).toEqual({
      config: null,
      final: true,
    });
    expect(stored).toBeNull();
    expect(await resolveFirebaseConfigDetailed({ env: {}, fetchFn: async () => ({ ok: false, status: 404 }) as Response, canFetch: true, cache })).toEqual({
      config: null,
      final: true,
    });
  });
});
