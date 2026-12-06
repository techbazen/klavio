/**
 * End-to-end check of practising on a real piano WITHOUT listening (input mode 'free'), plus
 * the input-mode cards and the "where do I find songs?" help, on a Galaxy Tab sized viewport.
 *
 *   PREVIEW=1 npx vite build --outDir /abs/dist
 *   node tests/e2e/free.mjs --dist /abs/dist --port 4431 --out /abs/shots-free
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');

const args = process.argv.slice(2);
const argOf = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const OUT = resolve(argOf('--out', 'tests/e2e/shots-free'));
const PORT = argOf('--port', '4431');
const DIST = argOf('--dist', '');
mkdirSync(OUT, { recursive: true });

const server = spawn(process.execPath, [resolve('node_modules/vite/bin/vite.js'), 'preview', '--port', PORT, '--strictPort', ...(DIST ? ['--outDir', resolve(DIST)] : [])], {
  stdio: 'pipe',
});
await new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error('preview server did not start')), 30000);
  server.stdout.on('data', (d) => String(d).includes(PORT) && (clearTimeout(t), res()));
  server.on('exit', (c) => rej(new Error(`preview exited ${c}`)));
});
const URL = `http://localhost:${PORT}/`;

const checks = [];
const errors = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok });
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true, isMobile: true, locale: 'nl-NL' });
  const page = await ctx.newPage();
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('/__/firebase/') && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  const shot = async (name) => {
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(OUT, `${name}.png`) });
  };

  await page.goto(URL);
  await page.waitForFunction(() => window.__klavio?.repo && window.__klavio.store.getState().settingsLoaded, null, { timeout: 30000 });
  await page.evaluate(() => {
    const st = window.__klavio.store.getState();
    st.setSettingsLocal({ ...st.settings, onboarded: true, inputMode: 'free' });
  });

  // ---------------------------------------------------------------- settings: four cards + panel
  await page.evaluate(() => window.__klavio.navigate({ name: 'settings' }));
  await page.waitForTimeout(800);
  const inputNav = page.getByRole('button', { name: /Piano verbinden/ }).first();
  if (await inputNav.count()) await inputNav.click();
  await page.waitForTimeout(500);
  const cards = await page.locator('.im-card').count();
  check('settings: four ways to play', cards === 4, `${cards} cards`);
  const freeOn = await page.locator('.im-card.on').innerText().catch(() => '');
  check('settings: free card selected', /zonder meeluisteren/i.test(freeOn), freeOn.split('\n')[0]);
  check('settings: free panel shown', (await page.locator('.fp-pedal').count()) === 1);
  await page.keyboard.press('PageDown');
  const pedal = await page.locator('.fp-pedal-state').innerText();
  check('settings: pedal test reacts to PageDown', /Volgende/.test(pedal), pedal);
  await shot('01-settings-free');

  // ---------------------------------------------------------------- learn, tap / pedal to move on
  const song = await page.evaluate(async () => {
    const songs = await window.__klavio.repo.listSongs();
    const s = songs.find((x) => /Kortjakje|Twinkle/.test(x.title)) ?? songs[0];
    return { id: s.id, title: s.title };
  });
  const stepKey = 'all:R:learn';
  await page.evaluate(
    ({ id, stepKey }) => {
      window.__klavio.store.getState().setPlayConfig({ songId: id, stepKey, opts: { mode: 'learn', hands: 'R', speed: 1, autoplayOtherHand: false }, arrangement: 'full', stepTitle: 'Rechterhand · Leren' });
      window.__klavio.navigate({ name: 'play', id });
    },
    { id: song.id, stepKey },
  );
  await page.waitForFunction(() => window.__klavio.player, null, { timeout: 15000 });
  await page.waitForSelector('.start-card .btn.primary:not([disabled])', { timeout: 30000 });
  const desc = await page.locator('.start-card .mode-desc').innerText();
  check('player: learn explained for free mode', /tik op het scherm|pedaal/i.test(desc), desc);
  const inputLabel = await page.locator('.start-card .input-label').innerText();
  check('player: input label says real piano', /zonder meeluisteren/i.test(inputLabel), inputLabel);
  await shot('02-player-start-free');

  // mode descriptions switch with the selected mode
  await page.locator('.start-card').getByRole('button', { name: 'Meespelen' }).click();
  const descPlay = await page.locator('.start-card .mode-desc').innerText();
  check('player: play-along explained', /zonder score/i.test(descPlay), descPlay);
  await page.locator('.start-card').getByRole('button', { name: 'Leren' }).click();

  await page.locator('.start-card .btn.primary').click();
  await page.waitForFunction(() => window.__klavio.player.engine.status === 'waiting', null, { timeout: 5000 });
  check('player: no count-in, waits right away', true);
  const frame = () => page.evaluate(() => {
    const f = window.__klavio.player.engine.frame();
    return { beat: f.beat, status: f.status, expected: [...f.expected], voices: window.__klavio.player.audio.activeVoices };
  });
  const f0 = await frame();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(250);
  const f1 = await frame();
  check('pedal (ArrowRight) moves to the next note', f1.beat > f0.beat, `${f0.beat.toFixed(2)} → ${f1.beat.toFixed(2)}`);
  check('moving on is silent (the real piano sounds)', f1.voices === 0, `voices ${f1.voices}`);
  await page.locator('.free-btn.next').click();
  await page.waitForTimeout(250);
  const f2 = await frame();
  check('Volgende button moves on', f2.beat > f1.beat, `${f1.beat.toFixed(2)} → ${f2.beat.toFixed(2)}`);
  await page.mouse.click(420, 300);
  await page.waitForTimeout(250);
  const f3 = await frame();
  check('tap on the note area moves on', f3.beat > f2.beat, `${f2.beat.toFixed(2)} → ${f3.beat.toFixed(2)}`);
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(300);
  const f4 = await frame();
  check('pedal back (ArrowLeft) goes to the previous note', f4.beat < f3.beat && f4.status === 'waiting', `${f3.beat.toFixed(2)} → ${f4.beat.toFixed(2)} ${f4.status}`);
  await shot('03-player-free-learn');

  // the rest of the song with the pedal
  for (let i = 0; i < 400; i++) {
    const st = await page.evaluate(() => window.__klavio.player?.engine.status);
    if (st !== 'waiting' && st !== 'playing') break;
    await page.keyboard.press('Space');
    await page.waitForTimeout(40);
  }
  await page.waitForSelector('.free-results', { timeout: 8000 }).catch(() => undefined);
  const res = (await page.locator('.free-results').innerText().catch(() => '')).replace(/\s+/g, ' ');
  check('results: "Goed geoefend" without stars', /Goed geoefend/.test(res) && (await page.locator('.res-star').count()) === 0, res.slice(0, 80));
  await shot('04-free-results');
  await page.waitForTimeout(600);
  const stored = await page.evaluate(async ({ id, stepKey }) => {
    const p = await window.__klavio.repo.getProgress(id);
    const sessions = await window.__klavio.repo.listSessions();
    return { best: p?.best?.[stepKey] ?? null, practiceSec: p?.practiceSec ?? p?.totalPracticeSec ?? null, session: sessions.find((s) => s.songId === id) ?? null };
  }, { id: song.id, stepKey });
  check('no stars recorded without listening', stored.best === null, JSON.stringify(stored.best));
  check('practice session logged, unscored', !!stored.session && stored.session.notesTotal === 0, stored.session ? `${stored.session.durationSec.toFixed(1)} s` : 'none');

  // ---------------------------------------------------------------- play along: silent unless asked
  await page.evaluate(({ id }) => {
    window.__klavio.store.getState().setPlayConfig({ songId: id, stepKey: null, opts: { mode: 'play', hands: 'both', speed: 1 }, arrangement: 'full' });
  }, { id: song.id });
  await page.waitForSelector('.start-card .btn.primary:not([disabled])', { timeout: 15000 });
  await page.locator('.start-card .btn.primary').click();
  await page.waitForTimeout(2500);
  const p1 = await page.evaluate(() => ({ status: window.__klavio.player.engine.status, mode: window.__klavio.player.engine.frame().mode, beat: window.__klavio.player.engine.beat, voices: window.__klavio.player.audio.activeVoices }));
  check('play along: notes keep moving', p1.status === 'playing' && p1.beat > 0.5, `${p1.status} beat ${p1.beat.toFixed(2)}`);
  check('play along: Klavio is silent', p1.voices === 0, `voices ${p1.voices}`);
  const guide = page.locator('.hud-actions button[title^="Klavio"]');
  check('play along: guide-sound toggle in the HUD', (await guide.count()) === 1);
  await guide.click();
  let maxVoices = 0;
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(100);
    maxVoices = Math.max(maxVoices, await page.evaluate(() => window.__klavio.player.audio.activeVoices));
  }
  check('play along: soft guide sound when switched on', maxVoices > 0, `max voices ${maxVoices}`);
  await shot('05-free-play-along');

  // ---------------------------------------------------------------- add: where to find songs
  await page.evaluate(() => window.__klavio.navigate({ name: 'add' }));
  await page.waitForSelector('.ar-find', { timeout: 10000 });
  await page.locator('#ar-find-q').fill('Comptine d’un autre été');
  // record what would open (this test machine has no internet)
  await page.evaluate(() => {
    window.__opened = [];
    window.open = (u) => (window.__opened.push(String(u)), null);
  });
  await page.locator('.ar-find-search button[type=submit]').click();
  await page.locator('.ar-find-search button[type=button]').click();
  const opened = await page.evaluate(() => window.__opened.map((u) => decodeURIComponent(u)));
  check('add: MuseScore search with the title', /^https:\/\/musescore\.com\/sheetmusic\?text=Comptine d’un autre été piano$/.test(opened[0] ?? ''), opened[0]);
  check('add: web search for a MIDI file', /^https:\/\/www\.google\.com\/search\?q=Comptine d’un autre été piano midi$/.test(opened[1] ?? ''), opened[1]);
  await page.locator('.ar-find').scrollIntoViewIfNeeded();
  await shot('06-add-find-songs');

  // ---------------------------------------------------------------- portrait
  await page.setViewportSize({ width: 800, height: 1280 });
  await page.evaluate(() => window.__klavio.navigate({ name: 'settings' }));
  await page.waitForTimeout(800);
  await shot('07-portrait-settings');
} finally {
  await browser.close();
  server.kill();
}

const failed = checks.filter((c) => !c.ok);
const realErrors = errors.filter((e) => !/musescore|google|ERR_|net::/i.test(e));
for (const e of realErrors) console.log(`  ERROR ${e}`);
console.log(`\n${checks.length - failed.length}/${checks.length} checks ok, ${realErrors.length} console errors. Screenshots in ${OUT}`);
process.exit(failed.length || realErrors.length ? 1 : 0);
