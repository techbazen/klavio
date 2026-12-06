import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// Set PREVIEW=1 to build a single-origin preview without the service worker (e.g. sandboxed hosts).
const preview = process.env.PREVIEW === '1';

export default defineConfig({
  define: { __PWA__: JSON.stringify(!preview) },
  plugins: [
    react(),
    !preview &&
      VitePWA({
        registerType: 'prompt',
        injectRegister: null,
        filename: 'sw.js',
        includeAssets: ['icons/*.png', 'icons/*.svg'],
        manifest: {
          id: '/',
          name: 'Klavio — leer je eigen nummers op piano',
          short_name: 'Klavio',
          description: 'Voeg je eigen nummers toe en leer ze spelen op je piano, met vallende noten, notenbalk en directe feedback.',
          lang: 'nl',
          start_url: './',
          scope: './',
          display: 'fullscreen',
          display_override: ['fullscreen', 'standalone'],
          orientation: 'landscape',
          background_color: '#15121B',
          theme_color: '#15121B',
          categories: ['music', 'education'],
          icons: [
            { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
            { src: 'icons/maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
            { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,svg,png,woff2,mp3}'],
          maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
          navigateFallback: 'index.html',
          navigateFallbackDenylist: [/^\/__\//],
          cleanupOutdatedCaches: true,
        },
      }),
  ].filter(Boolean),
  base: './',
  build: { target: 'es2022', sourcemap: !preview, chunkSizeWarningLimit: 1500 },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    // the pitch-detection tests analyse seconds of synthesised audio; on a busy or slower
    // machine some take longer than vitest's default 5 s, which is not a failure
    testTimeout: 60_000,
  },
} as never);
