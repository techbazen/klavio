/**
 * End-to-end check on a Samsung Galaxy Tab sized viewport (Tab S9: 1280x800 CSS px, DPR 2).
 *
 *   npm run build:preview && node tests/e2e/tablet.mjs [--url http://localhost:4173/] [--out shots]
 *   (parallel runs: [--dist /abs/outDir] [--port 4400] to serve another build on another port)
 *
 * Walks through onboarding, library, song page, a learn run played by a bot through the input
 * hub, results, progress, settings and the add-song flows; saves screenshots and fails on any
 * console error / page error.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

// Playwright is installed globally in CI images / dev machines; CJS require honours NODE_PATH.
const { chromium } = createRequire(import.meta.url)('playwright');

const args = process.argv.slice(2);
const argOf = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const OUT = resolve(argOf('--out', 'tests/e2e/shots'));
const ONLY = argOf('--only', '');
const SCALE = Number(argOf('--scale', '1'));
const PORT = argOf('--port', '4317');
const DIST = argOf('--dist', '');
mkdirSync(OUT, { recursive: true });

let server = null;
let URL = argOf('--url', '');
if (!URL) {
  const extra = DIST ? ['--outDir', resolve(DIST)] : [];
  server = spawn(process.execPath, [resolve('node_modules/vite/bin/vite.js'), 'preview', '--port', PORT, '--strictPort', ...extra], { stdio: 'pipe', env: { ...process.env } });
  URL = `http://localhost:${PORT}/`;
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('preview server did not start')), 30000);
    server.stdout.on('data', (d) => String(d).includes(PORT) && (clearTimeout(t), res()));
    server.on('exit', (c) => rej(new Error(`preview exited ${c}`)));
  });
}

const UA =
  'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const problems = [];
const results = [];
const log = (...a) => console.log('[e2e]', ...a);

async function newPage(browser, viewport) {
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: SCALE,
    hasTouch: true,
    isMobile: true,
    userAgent: UA,
    locale: 'nl-NL',
  });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`[console ${viewport.width}x${viewport.height}] ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`[pageerror ${viewport.width}x${viewport.height}] ${e.message}`));
  page.on('requestfailed', (r) => {
    const u = r.url();
    if (!u.includes('/__/firebase/')) problems.push(`[requestfailed] ${u} ${r.failure()?.errorText}`);
  });
  return { ctx, page };
}

async function shot(page, name) {
  await page.waitForTimeout(700);
  const file = join(OUT, `${name}.png`);
  await page.screenshot({ path: file });
  results.push(file);
  log('shot', name);
}

/** Overflow check: nothing may stick out horizontally on a tablet. */
async function checkOverflow(page, label) {
  const o = await page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    const bad = [];
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > w + 1 || r.left < -1) && getComputedStyle(el).position !== 'fixed') {
        // clipped or scrollable ancestors keep it inside the viewport
        let clipped = false;
        for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
          const ox = getComputedStyle(a).overflowX;
          if (ox !== 'visible') {
            const ar = a.getBoundingClientRect();
            if (ar.right <= w + 1 && ar.left >= -1) clipped = true;
            break;
          }
        }
        if (!clipped && getComputedStyle(el).pointerEvents !== 'none') bad.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} ${Math.round(r.left)}..${Math.round(r.right)}`);
      }
    }
    return bad.slice(0, 5);
  });
  if (o.length) problems.push(`[overflow ${label}] ${o.join(' | ')}`);
}

/** Small touch targets (< 40 css px) among visible buttons. */
async function checkTargets(page, label) {
  const small = await page.evaluate(() =>
    [...document.querySelectorAll('button, [role="button"], a, input[type="range"]')]
      .filter((b) => {
        const r = b.getBoundingClientRect();
        const s = getComputedStyle(b);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && (r.width < 36 || r.height < 36);
      })
      .map((b) => `${b.tagName.toLowerCase()}[${(b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 24)}] ${Math.round(b.getBoundingClientRect().width)}x${Math.round(b.getBoundingClientRect().height)}`)
      .slice(0, 8),
  );
  if (small.length) problems.push(`[small targets ${label}] ${small.join(' | ')}`);
}

async function clickText(page, re, opts = {}) {
  const loc = page.getByRole('button', { name: re }).first();
  await loc.waitFor({ state: 'visible', timeout: opts.timeout ?? 8000 });
  await loc.tap();
}

/** The bot: plays whatever the practice engine waits for (learn) or what is due (play). */
async function botPlay(page, maxMs = 90000) {
  return page.evaluate(async (maxMs) => {
    const k = window.__klavio;
    const svc = await k.input();
    const t0 = performance.now();
    const held = new Map();
    const playedIdx = new Set();
    let presses = 0;
    while (performance.now() - t0 < maxMs) {
      const ctrl = k.player;
      if (!ctrl) return { ok: false, reason: 'no player', presses };
      const f = ctrl.engine.frame();
      if (f.status === 'finished') return { ok: true, presses };
      const now = performance.now();
      for (const [midi, until] of held) {
        if (now >= until) {
          svc.hub.emit({ type: 'off', midi, velocity: 0, timeMs: now, source: 'touch' });
          held.delete(midi);
        }
      }
      if (f.status === 'waiting') {
        for (const midi of f.expected) {
          if (!held.has(midi)) {
            svc.hub.emit({ type: 'on', midi, velocity: 0.8, timeMs: now, source: 'touch' });
            held.set(midi, now + 120);
            presses++;
          }
        }
      } else if (f.status === 'playing' && f.mode === 'play') {
        const notes = f.song.notes;
        for (let i = 0; i < notes.length; i++) {
          const n = notes[i];
          if (playedIdx.has(i) || f.noteStatus[i] !== 0) continue;
          if (f.hands !== 'both' && n.hand !== (f.hands === 'left' ? 'L' : 'R')) continue;
          if (n.start <= f.beat + 0.02 && n.start > f.beat - 0.5) {
            playedIdx.add(i);
            if (held.has(n.midi)) svc.hub.emit({ type: 'off', midi: n.midi, velocity: 0, timeMs: now, source: 'touch' });
            svc.hub.emit({ type: 'on', midi: n.midi, velocity: 0.8, timeMs: now, source: 'touch' });
            held.set(n.midi, now + 100);
            presses++;
          }
        }
      }
      await new Promise((r) => setTimeout(r, 8));
    }
    return { ok: false, reason: 'timeout', presses };
  }, maxMs);
}

async function run() {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    // ---------------------------------------------------------------- landscape main journey
    const { ctx, page } = await newPage(browser, { width: 1280, height: 800 });
    const t0 = Date.now();
    await page.goto(URL, { waitUntil: 'load' });
    await page.waitForSelector('.onb, [class*="onb"], .app', { timeout: 20000 });
    log('first paint', Date.now() - t0, 'ms');
    await shot(page, '01-onboarding-welcome');
    await checkTargets(page, 'onboarding');

    // walk through onboarding: Beginnen -> level -> input (touch) -> goal -> Aan de slag
    await clickText(page, /beginnen/i);
    await shot(page, '02-onboarding-level');
    await page.getByRole('button', { name: /nog nooit/i }).or(page.getByRole('radio', { name: /nog nooit/i })).first().tap();
    await clickText(page, /verder/i);
    await shot(page, '03-onboarding-input');
    const touchCard = page.getByRole('button', { name: /scherm|aanraak/i }).or(page.getByRole('radio', { name: /scherm|aanraak/i })).first();
    if (await touchCard.count()) await touchCard.tap();
    await page.waitForTimeout(300);
    await shot(page, '04-onboarding-input-touch');
    await clickText(page, /^verder/i);
    await shot(page, '05-onboarding-goal');
    await clickText(page, /aan de slag/i);
    await page.waitForSelector('.rail', { timeout: 10000 });
    await page.waitForTimeout(800);
    await shot(page, '06-home');
    await checkOverflow(page, 'home');
    await checkTargets(page, 'home');

    // library: scroll to the songs grid
    await page.evaluate(() => document.querySelector('.main')?.scrollTo({ top: 99999 }));
    await shot(page, '07-home-library');
    await page.evaluate(() => document.querySelector('.main')?.scrollTo({ top: 0 }));

    // open the first song
    const songs = await page.evaluate(async () => (await window.__klavio.repo.listSongs()).map((s) => ({ id: s.id, title: s.title, notes: s.notes.length })));
    log('library', songs.length, 'songs');
    if (songs.length < 5) problems.push(`[library] only ${songs.length} songs`);
    const easiest = await page.evaluate(async () => {
      const list = await window.__klavio.repo.listSongs();
      list.sort((a, b) => a.difficulty - b.difficulty || a.notes.length - b.notes.length);
      return list[0].id;
    });
    await page.evaluate((id) => window.__klavio.navigate({ name: 'song', id }), easiest);
    await page.waitForTimeout(900);
    await shot(page, '08-song-detail');
    await checkOverflow(page, 'song');
    await checkTargets(page, 'song');
    await page.evaluate(() => document.querySelector('.main')?.scrollTo({ top: 99999 }));
    await shot(page, '09-song-detail-bottom');
    await page.evaluate(() => document.querySelector('.main')?.scrollTo({ top: 0 }));

    // start the recommended step
    await clickText(page, /^(start|begin|verder|leren|speel)/i);
    await page.waitForSelector('canvas', { timeout: 10000 });
    await page.waitForTimeout(1500);
    await shot(page, '10-player-ready');
    await checkTargets(page, 'player');
    // start by pressing the start button if there is one
    const startBtn = page.getByRole('button', { name: /^start|^begin/i }).first();
    if (await startBtn.count()) await startBtn.tap();
    await page.waitForTimeout(1200);
    await shot(page, '11-player-running');
    const bot = await botPlay(page, 120000);
    log('bot', JSON.stringify(bot));
    if (!bot.ok) problems.push(`[bot] ${bot.reason} after ${bot.presses} presses`);
    await page.waitForTimeout(2200);
    await shot(page, '12-results');
    const stars = await page.evaluate(() => document.querySelectorAll('.results .star.on, .res-stars .on, [data-star="on"]').length);
    log('stars shown', stars);

    // next: views (staff / split) in a fresh run
    await page.keyboard.press('Escape');
    await page.evaluate((id) => {
      window.__klavio.store.getState().setPlayConfig({ songId: id, stepKey: null, opts: { mode: 'listen', hands: 'both', speed: 1 }, arrangement: 'full' });
      window.__klavio.navigate({ name: 'play', id });
    }, easiest);
    await page.waitForTimeout(1500);
    const startBtn2 = page.getByRole('button', { name: /^start|^begin/i }).first();
    if (await startBtn2.count()) await startBtn2.tap();
    await page.waitForTimeout(2500);
    await shot(page, '13-player-listen-waterfall');
    await page.evaluate(() => window.__klavio.player?.setView('staff'));
    await page.waitForTimeout(1200);
    await shot(page, '14-player-staff');
    await page.evaluate(() => window.__klavio.player?.setView('split'));
    await page.waitForTimeout(1200);
    await shot(page, '15-player-split');
    await page.evaluate(() => window.__klavio.player?.pause());
    await page.waitForTimeout(500);
    await shot(page, '16-player-paused');

    for (const [name, route] of [
      ['17-progress', { name: 'progress' }],
      ['18-settings', { name: 'settings' }],
      ['19-add', { name: 'add' }],
    ]) {
      await page.evaluate((r) => window.__klavio.navigate(r), route);
      await page.waitForTimeout(900);
      await shot(page, name);
      await checkOverflow(page, name);
      await checkTargets(page, name);
    }

    // add a song by typing ABC
    const abcBtn = page.getByRole('button', { name: /abc|typ|tekst/i }).first();
    if (await abcBtn.count()) {
      await abcBtn.tap();
      await page.waitForTimeout(700);
      await shot(page, '20-add-abc');
    } else problems.push('[add] no ABC entry found');

    // import a MIDI file through the file input
    await page.evaluate(() => window.__klavio.navigate({ name: 'add' }));
    await page.waitForTimeout(600);
    const fileInput = page.locator('input[type="file"]').first();
    if (await fileInput.count()) {
      await fileInput.setInputFiles(resolve('tests/e2e/fixtures/twinkle.mid'));
      await page.waitForTimeout(1500);
      await shot(page, '21-import-preview');
      await checkOverflow(page, 'import');
    } else problems.push('[add] no file input');

    await ctx.close();

    // ---------------------------------------------------------------- portrait
    const p2 = await newPage(browser, { width: 800, height: 1280 });
    await p2.page.goto(URL, { waitUntil: 'load' });
    await p2.page.waitForSelector('.app, [class*="onb"]', { timeout: 20000 });
    await p2.page.evaluate(async () => {
      const k = window.__klavio;
      const s = await k.repo.getSettings();
      await k.repo.saveSettings({ ...s, onboarded: true });
      k.store.getState().setSettingsLocal({ ...s, onboarded: true });
      k.navigate({ name: 'home' }, { replace: true });
    });
    await p2.page.waitForTimeout(1200);
    await shot(p2.page, '30-portrait-home');
    await checkOverflow(p2.page, 'portrait-home');
    const id2 = await p2.page.evaluate(async () => (await window.__klavio.repo.listSongs())[0].id);
    await p2.page.evaluate((id) => window.__klavio.navigate({ name: 'song', id }), id2);
    await p2.page.waitForTimeout(900);
    await shot(p2.page, '31-portrait-song');
    await checkOverflow(p2.page, 'portrait-song');
    await p2.page.evaluate((id) => window.__klavio.navigate({ name: 'play', id }), id2);
    await p2.page.waitForTimeout(1800);
    await shot(p2.page, '32-portrait-player');
    await p2.ctx.close();
  } finally {
    await browser.close();
  }
}

let failed = false;
try {
  await run();
} catch (e) {
  failed = true;
  problems.push(`[crash] ${e.stack || e}`);
} finally {
  server?.kill();
}
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ problems, screenshots: results }, null, 2));
console.log(`\n${results.length} screenshots in ${OUT}`);
if (problems.length) {
  console.log(`\n${problems.length} problem(s):`);
  for (const p of problems) console.log(' -', p);
}
process.exit(failed || problems.some((p) => /pageerror|crash|console/.test(p)) ? 1 : 0);
