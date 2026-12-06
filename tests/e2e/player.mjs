/**
 * End-to-end check of the practice experience (the Player screen) on Galaxy Tab sized
 * viewports, driven through the real app with a bot that plays through the input hub.
 *
 *   PREVIEW=1 npx vite build --outDir /abs/dist
 *   node tests/e2e/player.mjs --dist /abs/dist --port 4411 --out /abs/shots [--only learn,play,...]
 *
 * Phases (all by default): learn, play, listen, loop, tempo, transport, results, hints, perf, leak,
 * audio, views. Every phase records checks; the script exits non-zero when a check fails or the
 * page logs an error.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');

const args = process.argv.slice(2);
const argOf = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const OUT = resolve(argOf('--out', 'tests/e2e/shots-player'));
const PORT = argOf('--port', '4411');
const DIST = argOf('--dist', '');
const ONLY = argOf('--only', '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const SONGS_ARG = argOf('--songs', '');
mkdirSync(OUT, { recursive: true });

const UA =
  'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LAND = { width: 1280, height: 800 };
const PORT_VP = { width: 800, height: 1280 };

/** The seven songs the practice experience is checked with (ids of the built-in library). */
const SONGS = (SONGS_ARG ? SONGS_ARG.split(',') : [
  'builtin-twinkle-twinkle',
  'builtin-ode-an-die-freude',
  'builtin-happy-birthday',
  'builtin-fur-elise',
  'builtin-canon-in-d',
  'builtin-prelude-in-c',
  'builtin-rondo-alla-turca',
]);

const problems = [];
const checks = [];
const log = (...a) => console.log('[player-e2e]', ...a);
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '  ok ' : ' FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}
const want = (phase) => ONLY.length === 0 || ONLY.includes(phase);

// ------------------------------------------------------------------------------ server

let server = null;
let URL = argOf('--url', '');
if (!URL) {
  const extra = DIST ? ['--outDir', resolve(DIST)] : [];
  server = spawn(process.execPath, [resolve('node_modules/vite/bin/vite.js'), 'preview', '--port', PORT, '--strictPort', '--bypass-lock', ...extra], {
    stdio: 'pipe',
    env: { ...process.env },
  });
  URL = `http://localhost:${PORT}/`;
  await new Promise((res, rej) => {
    let err = '';
    const t = setTimeout(() => rej(new Error('preview server did not start')), 30000);
    server.stdout.on('data', (d) => String(d).includes(PORT) && (clearTimeout(t), res()));
    server.stderr.on('data', (d) => (err += d));
    server.on('exit', (c) => rej(new Error(`preview exited ${c} ${err}`)));
  });
}

// ------------------------------------------------------------------------------ helpers

async function newPage(browser, viewport, initScript) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: true, isMobile: true, userAgent: UA, locale: 'nl-NL' });
  if (initScript) await ctx.addInitScript(initScript);
  const page = await ctx.newPage();
  const tag = `${viewport.width}x${viewport.height}`;
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`[console ${tag}] ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`[pageerror ${tag}] ${e.message}`));
  await page.goto(URL, { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__klavio?.repo, null, { timeout: 20000 });
  await page.evaluate(async () => {
    const k = window.__klavio;
    const s = await k.repo.getSettings();
    await k.repo.saveSettings({ ...s, onboarded: true });
    k.store.getState().setSettingsLocal({ ...s, onboarded: true });
    k.navigate({ name: 'home' }, { replace: true });
  });
  await page.waitForTimeout(400);
  return { ctx, page };
}

async function shot(page, name) {
  const file = join(OUT, `${name}.png`);
  await page.screenshot({ path: file });
  return file;
}

/** Open the player for a song with a play config (as the song page does). */
async function openPlayer(page, id, opts, extra = {}) {
  await page.evaluate(
    ({ id, opts, extra }) => {
      const k = window.__klavio;
      k.navigate({ name: 'home' }, { replace: true });
      k.store.getState().setPlayConfig({ songId: id, stepKey: null, opts, arrangement: 'full', ...extra });
    },
    { id, opts, extra },
  );
  await page.waitForTimeout(120);
  await page.evaluate((id) => window.__klavio.navigate({ name: 'play', id }), id);
  await page.waitForFunction(() => !!window.__klavio.player && window.__klavio.player.engine.status === 'ready', null, { timeout: 10000 });
  // the Start button is enabled once the piano samples are ready
  await page.waitForFunction(() => !document.querySelector('.start-card .btn.primary')?.hasAttribute('disabled'), null, { timeout: 20000 });
}

async function tapStart(page) {
  await page.locator('.start-card .btn.primary').tap();
}

/**
 * The bot. Learn mode: plays the keys the engine waits for. Play mode: plays every note of the
 * practised hands at its time (offsetMs late; every `missEvery`-th note is skipped).
 */
async function bot(page, { maxMs = 150000, missEvery = 0, offsetMs = 0, stopAtBeat = null, wrongEvery = 0 } = {}) {
  return page.evaluate(
    async ({ maxMs, missEvery, offsetMs, stopAtBeat, wrongEvery }) => {
      const k = window.__klavio;
      const svc = await k.input();
      const ctrl0 = k.player;
      const t0 = performance.now();
      const held = new Map();
      const done = new Set();
      let presses = 0;
      let skipped = 0;
      let count = 0;
      let wrong = 0;
      const emit = (type, midi, timeMs) => svc.hub.emit({ type, midi, velocity: type === 'on' ? 0.8 : 0, timeMs, source: 'touch' });
      while (performance.now() - t0 < maxMs) {
        const ctrl = k.player;
        if (!ctrl || ctrl !== ctrl0) return { ok: false, reason: 'player gone', presses };
        const f = ctrl.engine.frame();
        const now = performance.now();
        for (const [midi, until] of held) {
          if (now >= until) {
            emit('off', midi, now);
            held.delete(midi);
          }
        }
        if (f.status === 'finished') {
          for (const midi of held.keys()) emit('off', midi, now);
          return { ok: true, presses, skipped, wrong };
        }
        if (stopAtBeat != null && f.beat >= stopAtBeat) return { ok: true, stopped: true, presses, skipped, beat: f.beat, status: f.status };
        if (f.status === 'waiting') {
          for (const midi of f.expected) {
            if (held.has(midi)) continue;
            count++;
            if (wrongEvery && count % wrongEvery === 0) {
              emit('on', midi + 1, now);
              emit('off', midi + 1, now + 1);
              wrong++;
            }
            emit('on', midi, now);
            held.set(midi, now + 120);
            presses++;
          }
        } else if (f.status === 'playing' && f.mode === 'play') {
          const eng = ctrl.engine;
          const notes = f.song.notes;
          const speed = eng.options.speed;
          // song seconds per beat at the playhead (tempo map of the song)
          const bpm = (f.song.tempos.filter((t) => t.beat <= f.beat).pop() ?? f.song.tempos[0] ?? { bpm: 120 }).bpm;
          const beatsPerMs = (bpm / 60000) * speed;
          for (let i = 0; i < notes.length; i++) {
            const n = notes[i];
            if (done.has(i) || f.noteStatus[i] !== 0) continue;
            if (f.hands !== 'both' && n.hand !== f.hands) continue;
            if (n.start > f.beat + 0.3) continue;
            if (n.start < f.beat - 2) continue;
            // exact moment the note is due (+ offset), stamped on the event like a MIDI timestamp
            const dueMs = now + (n.start - f.beat) / beatsPerMs + offsetMs;
            if (dueMs > now) continue;
            done.add(i);
            count++;
            if (missEvery && count % missEvery === 0) {
              skipped++;
              continue;
            }
            if (held.has(n.midi)) emit('off', n.midi, dueMs - 1);
            emit('on', n.midi, dueMs);
            held.set(n.midi, now + Math.max(40, Math.min(500, (n.dur / beatsPerMs) * 0.8)));
            presses++;
          }
        }
        await new Promise((r) => requestAnimationFrame(r));
      }
      return { ok: false, reason: 'timeout', presses, beat: k.player?.engine.beat, status: k.player?.engine.status };
    },
    { maxMs, missEvery, offsetMs, stopAtBeat, wrongEvery },
  );
}

/** Wait until the results card is shown and read it. */
async function readResults(page) {
  await page.waitForSelector('.results', { timeout: 15000 });
  await page.waitForTimeout(1400); // stars animate in
  return page.evaluate(() => {
    const r = document.querySelector('.results');
    return {
      title: r.querySelector('h2')?.textContent ?? '',
      starsOn: r.querySelectorAll('.res-star.on').length,
      acc: r.querySelector('.res-donut-label span')?.textContent ?? '',
      buttons: [...r.querySelectorAll('.res-actions button')].map((b) => b.textContent.trim()),
    };
  });
}

async function closeResultsToHome(page) {
  await page.evaluate(() => window.__klavio.navigate({ name: 'home' }, { replace: true }));
  await page.waitForTimeout(200);
}

/** Install spies on the controller's audio engine: counts every scheduled/cancelled sound. */
async function spyAudio(page) {
  await page.evaluate(() => {
    const ctrl = window.__klavio.player;
    const a = ctrl.audio;
    const log = { notes: [], clicks: [], cancels: [], offs: 0, sfx: [] };
    window.__audioSpy = log;
    if (a.__spied) return;
    a.__spied = true;
    const wrap = (name, fn) => {
      const orig = a[name].bind(a);
      a[name] = (...args) => {
        fn(...args);
        return orig(...args);
      };
    };
    wrap('schedulePerf', (midi, vel, dur, at) => window.__audioSpy.notes.push({ midi, dur, at, t: performance.now() / 1000 }));
    wrap('clickPerf', (accent, at) => window.__audioSpy.clicks.push({ accent, at, t: performance.now() / 1000 }));
    wrap('cancelScheduledPerf', (from, o) => window.__audioSpy.cancels.push({ from, midis: o?.midis ? [...o.midis] : null, clicks: !!o?.clicks, t: performance.now() / 1000 }));
    wrap('allNotesOff', () => window.__audioSpy.offs++);
    wrap('sfx', (k) => window.__audioSpy.sfx.push(k));
  });
}

async function progressOf(page, id) {
  return page.evaluate(async (id) => (await window.__klavio.repo.getProgress(id))?.best ?? {}, id);
}

async function songInfo(page, id) {
  return page.evaluate(async (id) => {
    const s = await window.__klavio.repo.getSong(id);
    return { title: s.title, sections: s.sections, lengthBeats: s.lengthBeats, notes: s.notes.length, L: s.notes.filter((n) => n.hand === 'L').length, R: s.notes.filter((n) => n.hand === 'R').length, bpm: s.tempos[0]?.bpm };
  }, id);
}

/** The learning path of a song as the app builds it (via the song page's step list in the store). */
async function learningPath(page, id) {
  // the Player module (lazy loaded) installs the hook
  if (!(await page.evaluate(() => !!window.__klavio.path))) {
    await openPlayer(page, id, { mode: 'learn', hands: 'both', speed: 1, loop: null });
    await page.evaluate(() => window.__klavio.navigate({ name: 'home' }, { replace: true }));
  }
  return page.evaluate(async (id) => {
    const mod = window.__klavio.path;
    const s = await window.__klavio.repo.getSong(id);
    return mod ? mod.buildLearningPath(s).map((x) => ({ key: x.key, title: x.title, hands: x.hands, mode: x.mode, speed: x.speed, range: x.range, sectionId: x.sectionId })) : null;
  }, id);
}

// ------------------------------------------------------------------------------ phases

async function phaseLearn(browser) {
  const { ctx, page } = await newPage(browser, LAND);
  for (const id of SONGS) {
    const info = await songInfo(page, id);
    const path = await learningPath(page, id);
    if (!path) {
      check(`learn ${id}: learning path exposed`, false);
      continue;
    }
    // first right-hand and left-hand steps of the path, then both hands on the whole song
    const stepR = path.find((s) => s.hands === 'R' && s.mode === 'learn');
    const stepL = path.find((s) => s.hands === 'L' && s.mode === 'learn');
    const runs = [stepR, stepL].filter(Boolean).map((s) => ({ label: s.key, stepKey: s.key, opts: { mode: 'learn', hands: s.hands, speed: s.speed, loop: s.sectionId ? s.range : null }, stepTitle: s.title }));
    runs.push({ label: 'all:both:learn@1.5', stepKey: null, opts: { mode: 'learn', hands: 'both', speed: 1.5, loop: null } });
    for (const run of runs) {
      await openPlayer(page, id, run.opts, { stepKey: run.stepKey, stepTitle: run.stepTitle });
      await tapStart(page);
      const t0 = Date.now();
      const b = await bot(page, { maxMs: 150000 });
      const sum = await page.evaluate(() => window.__klavio.player?.engine.summary());
      const res = b.ok ? await readResults(page) : null;
      const ok = b.ok && sum && sum.stars === 3 && sum.accuracy > 0.99 && res?.starsOn === 3;
      check(`learn ${info.title} ${run.label}`, ok, `bot ${JSON.stringify(b)} acc ${sum?.accuracy?.toFixed(3)} stars ${sum?.stars} hit ${sum?.notesHit}/${sum?.notesTotal} shown ${res?.starsOn}★ ${res?.acc} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      if (run.stepKey) {
        await page.waitForTimeout(300);
        const best = await progressOf(page, id);
        check(`learn ${info.title} ${run.label}: persisted`, best[run.stepKey]?.stars === 3, JSON.stringify(best[run.stepKey] ?? null));
      }
      if (id === SONGS[0] && run === runs[0]) await shot(page, 'learn-results');
      await closeResultsToHome(page);
    }
  }
  await ctx.close();
}

async function phasePlay(browser) {
  const { ctx, page } = await newPage(browser, LAND);
  for (const id of SONGS) {
    const info = await songInfo(page, id);
    await openPlayer(page, id, { mode: 'play', hands: 'both', speed: 1, loop: null, autoplayOtherHand: false });
    await tapStart(page);
    const b = await bot(page, { maxMs: 150000 });
    const sum = await page.evaluate(() => window.__klavio.player?.engine.summary());
    const res = b.ok ? await readResults(page) : null;
    check(`play perfect ${info.title}`, b.ok && sum.stars === 3 && sum.accuracy >= 0.97 && sum.missed === 0 && sum.wrong === 0 && res?.starsOn === 3, `acc ${sum?.accuracy?.toFixed(3)} perfect ${sum?.perfect} good ${sum?.good} missed ${sum?.missed} wrong ${sum?.wrong} offsets p50 ${median(sum?.offsets ?? [])}ms shown ${res?.starsOn}★`);
    if (id === 'builtin-fur-elise') await shot(page, 'play-results-perfect');
    await closeResultsToHome(page);
  }
  // a bot that misses every other note must not get three stars; a +150 ms late bot loses perfects
  for (const id of ['builtin-twinkle-twinkle', 'builtin-rondo-alla-turca']) {
    const info = await songInfo(page, id);
    await openPlayer(page, id, { mode: 'play', hands: 'both', speed: 1, loop: null, autoplayOtherHand: false });
    await tapStart(page);
    const b = await bot(page, { maxMs: 150000, missEvery: 2 });
    const sum = await page.evaluate(() => window.__klavio.player?.engine.summary());
    const res = b.ok ? await readResults(page) : null;
    check(`play half-missed ${info.title}`, b.ok && sum.stars === 0 && sum.accuracy < 0.6 && res?.starsOn === 0, `acc ${sum?.accuracy?.toFixed(3)} stars ${sum?.stars} missed ${sum?.missed}/${sum?.notesTotal} title "${res?.title}"`);
    if (id === 'builtin-rondo-alla-turca') await shot(page, 'play-results-half');
    await closeResultsToHome(page);
  }
  {
    const id = 'builtin-ode-an-die-freude';
    await openPlayer(page, id, { mode: 'play', hands: 'both', speed: 1, loop: null, autoplayOtherHand: false });
    await tapStart(page);
    // 120 ms late: clearly outside "perfect", safely inside "good" despite timer jitter
    const b = await bot(page, { maxMs: 150000, offsetMs: 120 });
    const sum = await page.evaluate(() => window.__klavio.player?.engine.summary());
    check(`play +120ms late Ode`, b.ok && sum.perfect === 0 && sum.good === sum.notesTotal && sum.stars === 1, `acc ${sum?.accuracy?.toFixed(3)} stars ${sum?.stars} perfect ${sum?.perfect} good ${sum?.good} missed ${sum?.missed}`);
    await closeResultsToHome(page);
  }
  // right hand only with the app playing the left hand
  {
    const id = 'builtin-canon-in-d';
    await openPlayer(page, id, { mode: 'play', hands: 'R', speed: 1, loop: null, autoplayOtherHand: true });
    await spyAudio(page);
    await tapStart(page);
    const b = await bot(page, { maxMs: 150000 });
    const sum = await page.evaluate(() => window.__klavio.player?.engine.summary());
    const spy = await page.evaluate(() => window.__audioSpy);
    const info = await songInfo(page, id);
    check(`play RH + auto LH Canon`, b.ok && sum.stars === 3 && sum.notesTotal === info.R && spy.notes.length === info.L, `acc ${sum?.accuracy?.toFixed(3)} total ${sum?.notesTotal}/${info.R} auto notes ${spy.notes.length}/${info.L}`);
    await closeResultsToHome(page);
  }
  await ctx.close();
}

function median(a) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}

async function phaseListen(browser) {
  const { ctx, page } = await newPage(browser, LAND);
  for (const id of SONGS) {
    const info = await songInfo(page, id);
    const speed = id === 'builtin-rondo-alla-turca' || id === 'builtin-twinkle-twinkle' ? 1 : 2;
    await openPlayer(page, id, { mode: 'listen', hands: 'both', speed, loop: null });
    await spyAudio(page);
    await tapStart(page);
    // sample the playhead every frame: it must move forward smoothly
    const r = await page.evaluate(async () => {
      const k = window.__klavio;
      const beats = [];
      const t0 = performance.now();
      while (performance.now() - t0 < 150000) {
        const p = k.player;
        if (!p) return { ok: false, reason: 'gone' };
        const f = p.engine.frame();
        beats.push([performance.now(), f.beat]);
        if (f.status === 'finished') break;
        await new Promise((r) => requestAnimationFrame(r));
      }
      let back = 0;
      let maxJump = 0;
      for (let i = 1; i < beats.length; i++) {
        const d = beats[i][1] - beats[i - 1][1];
        if (d < -1e-6) back++;
        maxJump = Math.max(maxJump, d);
      }
      return { ok: k.player.engine.status === 'finished', frames: beats.length, back, maxJump, last: beats.at(-1)[1] };
    });
    const spy = await page.evaluate(() => window.__audioSpy);
    const uniq = new Set(spy.notes.map((n) => `${n.midi}@${n.at.toFixed(3)}`)).size;
    await page.waitForTimeout(600);
    const card = await page.evaluate(() => ({ results: !!document.querySelector('.results'), listenEnd: !!document.querySelector('.listen-end'), stars: document.querySelectorAll('.res-star').length }));
    check(`listen ${info.title} @${speed}`, r.ok && r.back === 0 && spy.notes.length === info.notes && uniq === info.notes, `frames ${r.frames} backwards ${r.back} max step ${r.maxJump?.toFixed(3)} beats, auto notes ${spy.notes.length}/${info.notes} (unique ${uniq})`);
    check(`listen ${info.title}: end card without stars`, card.listenEnd && card.stars === 0, JSON.stringify(card));
    if (id === SONGS[0]) await shot(page, 'listen-end');
    await closeResultsToHome(page);
  }
  await ctx.close();
}

async function phaseLoop(browser) {
  const { ctx, page } = await newPage(browser, LAND);
  const id = 'builtin-ode-an-die-freude';
  const info = await songInfo(page, id);
  const sec = info.sections[1];
  // a learning-path step over a section: one pass, then results
  await openPlayer(page, id, { mode: 'learn', hands: 'R', speed: 1, loop: { startBeat: sec.startBeat, endBeat: sec.endBeat } }, { stepKey: `${sec.id}:R:learn`, stepTitle: 'Deel 2 · Rechterhand · Leren' });
  await tapStart(page);
  const b1 = await bot(page, { maxMs: 60000 });
  const res1 = b1.ok ? await readResults(page) : null;
  const best = await progressOf(page, id);
  check('loop: learning-path section step ends with results', b1.ok && res1?.starsOn === 3 && best[`${sec.id}:R:learn`]?.stars === 3, JSON.stringify({ b1, res1, best: best[`${sec.id}:R:learn`] }));
  await closeResultsToHome(page);

  // a hand-made loop (set from the timeline while playing) repeats
  await openPlayer(page, id, { mode: 'play', hands: 'R', speed: 1.5, loop: null, autoplayOtherHand: true });
  await tapStart(page);
  await page.evaluate((sec) => {
    const p = window.__klavio.player;
    window.__loops = 0;
    p.engine.on('loop', () => window.__loops++);
    p.setOptions({ loop: { startBeat: sec.startBeat, endBeat: sec.endBeat } });
  }, sec);
  const t0 = Date.now();
  await page.waitForFunction(() => window.__loops >= 2 || window.__klavio.player?.engine.status === 'finished', null, { timeout: 60000 }).catch(() => undefined);
  const lp = await page.evaluate(() => ({ loops: window.__loops, status: window.__klavio.player.engine.status, beat: window.__klavio.player.engine.beat, results: !!document.querySelector('.results') }));
  check('loop: hand-made loop repeats', lp.loops >= 2 && lp.status !== 'finished' && !lp.results, `${JSON.stringify(lp)} after ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  await shot(page, 'loop-handmade');
  // the loop chip clears the loop
  await page.locator('.loop-chip').tap();
  await page.waitForTimeout(200);
  const cleared = await page.evaluate(() => window.__klavio.player.engine.options.loop);
  check('loop: loop chip clears the loop', cleared === null);
  await closeResultsToHome(page);
  await ctx.close();
}

async function phaseTempo(browser) {
  const { ctx, page } = await newPage(browser, LAND);
  const id = 'builtin-rondo-alla-turca';
  // listen at 100%, change tempo a few times mid-play: every note sounds exactly once, none hang
  await openPlayer(page, id, { mode: 'listen', hands: 'both', speed: 1, loop: null, metronome: true });
  await spyAudio(page);
  await tapStart(page);
  for (const sp of [0.75, 0.5, 1.25, 1]) {
    await page.waitForTimeout(1500);
    await page.evaluate((sp) => window.__klavio.player.setOptions({ speed: sp }), sp);
  }
  await page.waitForFunction(() => window.__klavio.player?.engine.status === 'finished', null, { timeout: 90000 });
  await page.waitForTimeout(2500);
  const r = await page.evaluate(() => {
    const spy = window.__audioSpy;
    // notes whose scheduled time is still in the future after a cancel were withdrawn; the
    // effective set = scheduled - cancelled (same midi, at >= cancel.from)
    const eff = [];
    for (const n of spy.notes) eff.push({ ...n, live: true });
    for (const c of spy.cancels) {
      // withdrawn: scheduled before this cancel, for a time after its "from", same key
      for (const n of eff) if (n.live && n.t <= c.t && n.at >= c.from - 1e-6 && (!c.midis || c.midis.includes(n.midi))) n.live = false;
    }
    const a = window.__klavio.player.audio;
    const voices = a.tracker ? [...a.tracker.all()].length : -1;
    return { scheduled: spy.notes.length, cancels: spy.cancels.length, live: eff.filter((n) => n.live).length, voices };
  });
  const info = await songInfo(page, id);
  check('tempo: changes mid-play schedule every note once', r.live === info.notes, `scheduled ${r.scheduled}, cancels ${r.cancels}, effective ${r.live}/${info.notes}`);
  check('tempo: no stuck voices after the end', r.voices === 0, `voices ${r.voices}`);
  await closeResultsToHome(page);

  // play mode with the bot while tempo changes: still a perfect run
  await openPlayer(page, 'builtin-twinkle-twinkle', { mode: 'play', hands: 'both', speed: 1, loop: null, autoplayOtherHand: false });
  await tapStart(page);
  const botP = bot(page, { maxMs: 90000 });
  await page.waitForTimeout(5000);
  await page.evaluate(() => window.__klavio.player.setOptions({ speed: 0.7 }));
  await page.waitForTimeout(4000);
  await page.evaluate(() => window.__klavio.player.setOptions({ speed: 1.2 }));
  const b = await botP;
  const sum = await page.evaluate(() => window.__klavio.player?.engine.summary());
  check('tempo: play-mode bot stays perfect across tempo changes', b.ok && sum.stars === 3 && sum.wrong === 0 && sum.missed === 0, `acc ${sum?.accuracy?.toFixed(3)} missed ${sum?.missed} wrong ${sum?.wrong}`);
  await closeResultsToHome(page);
  await ctx.close();
}

async function phaseTransport(browser) {
  const { ctx, page } = await newPage(browser, LAND);
  const id = 'builtin-canon-in-d';
  await openPlayer(page, id, { mode: 'learn', hands: 'both', speed: 1, loop: null });
  await tapStart(page);
  await bot(page, { stopAtBeat: 10, maxMs: 30000 });
  // pause via the HUD button
  await page.locator('.hud .pause-btn').tap();
  await page.waitForTimeout(300);
  let st = await page.evaluate(() => ({ status: window.__klavio.player.engine.status, sheet: !!document.querySelector('.pause-sheet') }));
  check('transport: pause button pauses and shows the menu', st.status === 'paused' && st.sheet, JSON.stringify(st));
  await shot(page, 'paused-menu');
  // switch hands, mode and view while paused
  const sheet = page.locator('.pause-sheet');
  await sheet.getByRole('button', { name: /^rechts$/i }).tap().catch(() => undefined);
  await sheet.getByRole('button', { name: /^meespelen$/i }).tap().catch(() => undefined);
  await sheet.getByRole('button', { name: /notenbalk/i }).tap().catch(() => undefined);
  await page.waitForTimeout(300);
  st = await page.evaluate(() => {
    const p = window.__klavio.player;
    const o = p.engine.options;
    return { status: p.engine.status, hands: o.hands, mode: o.mode, view: p.stage.opts.view, sheet: !!document.querySelector('.pause-sheet') };
  });
  check('transport: hands/mode/view change while paused', st.status === 'paused' && st.hands === 'R' && st.mode === 'play' && st.view === 'staff' && st.sheet, JSON.stringify(st));
  await shot(page, 'paused-after-switch');
  // resume
  await sheet.getByRole('button', { name: /verder spelen/i }).tap();
  await page.waitForTimeout(300);
  st = await page.evaluate(() => ({ status: window.__klavio.player.engine.status, sheet: !!document.querySelector('.pause-sheet') }));
  check('transport: resume', (st.status === 'countin' || st.status === 'playing') && !st.sheet, JSON.stringify(st));
  // the bot plays on in play mode with the right hand; no wrong notes from the switch
  const b = await bot(page, { stopAtBeat: 30, maxMs: 40000 });
  let sum = await page.evaluate(() => window.__klavio.player.engine.summary());
  check('transport: play after switching is judged correctly', b.ok && sum.wrong === 0 && sum.missed === 0, `hit ${sum.notesHit} missed ${sum.missed} wrong ${sum.wrong}`);
  // seek via the engine (timeline tap) while playing: count-in, notes after the seek point pending
  await page.evaluate(() => window.__klavio.player.seek(48));
  await page.waitForTimeout(100);
  st = await page.evaluate(() => ({ status: window.__klavio.player.engine.status, beat: window.__klavio.player.engine.beat }));
  check('transport: seek while playing restarts there with a count-in', st.status === 'countin' && st.beat < 48 && st.beat > 40, JSON.stringify(st));
  const b2 = await bot(page, { stopAtBeat: 60, maxMs: 40000 });
  sum = await page.evaluate(() => window.__klavio.player.engine.summary());
  check('transport: play after seek is judged correctly', b2.ok && sum.wrong === 0 && sum.missed === 0, `hit ${sum.notesHit} missed ${sum.missed} wrong ${sum.wrong}`);
  // scrub while paused: drag on the note area
  await page.evaluate(() => window.__klavio.player.pause());
  await page.keyboard.press('Escape').catch(() => undefined);
  await page.waitForTimeout(200);
  const before = await page.evaluate(() => window.__klavio.player.engine.beat);
  // drag down on the canvas (above the keyboard): moves the playhead forward (notes come down)
  await page.evaluate(() => document.querySelector('.modal-backdrop, .modal')?.remove());
  const cv = page.locator('canvas.stage-canvas');
  const box = await cv.boundingBox();
  await page.mouse.move(box.x + 640, box.y + 300);
  await page.mouse.down();
  await page.mouse.move(box.x + 640, box.y + 420, { steps: 6 });
  await page.mouse.up();
  const after = await page.evaluate(() => window.__klavio.player.engine.beat);
  check('transport: scrub on the highway while paused moves the playhead', Math.abs(after - before) > 0.5, `beat ${before.toFixed(2)} -> ${after.toFixed(2)}`);
  // restart from the pause menu
  await page.evaluate(() => window.__klavio.navigate({ name: 'home' }, { replace: true }));
  await openPlayer(page, id, { mode: 'play', hands: 'both', speed: 1, loop: null, autoplayOtherHand: false });
  await tapStart(page);
  await bot(page, { stopAtBeat: 6, maxMs: 30000 });
  await page.locator('.hud .pause-btn').tap();
  await page.waitForTimeout(200);
  await page.locator('.pause-sheet').getByRole('button', { name: /opnieuw beginnen/i }).tap();
  await page.waitForTimeout(150);
  st = await page.evaluate(() => {
    const e = window.__klavio.player.engine;
    const s = e.summary();
    return { status: e.status, beat: e.beat, hit: s.notesHit, sheet: !!document.querySelector('.pause-sheet') };
  });
  check('transport: restart from the pause menu', st.status === 'countin' && st.beat < 0 && st.hit === 0 && !st.sheet, JSON.stringify(st));
  // keyboard space toggles pause
  await page.waitForTimeout(2000);
  await page.keyboard.press('Space');
  await page.waitForTimeout(150);
  st = await page.evaluate(() => ({ status: window.__klavio.player.engine.status }));
  check('transport: space bar pauses', st.status === 'paused', JSON.stringify(st));
  // count-in + metronome clicks in play mode
  await page.evaluate(() => window.__klavio.navigate({ name: 'home' }, { replace: true }));
  await openPlayer(page, 'builtin-happy-birthday', { mode: 'play', hands: 'both', speed: 1, loop: null, metronome: true, countInBars: 1 });
  await spyAudio(page);
  await tapStart(page);
  await page.waitForTimeout(300);
  await shot(page, 'countin');
  await page.waitForTimeout(3500);
  const spy = await page.evaluate(() => window.__audioSpy);
  const accents = spy.clicks.filter((c) => c.accent).length;
  check('transport: count-in + metronome clicks (3/4 with pickup)', spy.clicks.length >= 6 && accents >= 2, `clicks ${spy.clicks.length} accents ${accents}`);
  await page.evaluate(() => window.__klavio.navigate({ name: 'home' }, { replace: true }));
  await ctx.close();
}

async function phaseResults(browser) {
  const { ctx, page } = await newPage(browser, LAND);
  const id = 'builtin-twinkle-twinkle';
  await page.evaluate(async (id) => {
    // fresh progress for this song
    const k = window.__klavio;
    if (k.repo.resetProgress) await k.repo.resetProgress(id);
  }, id);
  const path = await learningPath(page, id);
  const s0 = path[0];
  await openPlayer(page, id, { mode: s0.mode, hands: s0.hands, speed: 2, loop: s0.sectionId ? s0.range : null }, { stepKey: s0.key, stepTitle: s0.title });
  await tapStart(page);
  await bot(page);
  await readResults(page);
  await shot(page, 'results-learn');
  // Opnieuw: same step again, fresh run
  await page.locator('.res-actions').getByRole('button', { name: /opnieuw/i }).tap();
  await page.waitForTimeout(500);
  let st = await page.evaluate(() => ({ status: window.__klavio.player?.engine.status, results: !!document.querySelector('.results'), loop: window.__klavio.player?.engine.options.loop, hands: window.__klavio.player?.engine.options.hands }));
  check('results: Opnieuw starts the same step again', st.status === 'ready' && !st.results && st.hands === s0.hands, JSON.stringify(st));
  await tapStart(page);
  await bot(page);
  await readResults(page);
  // Volgende stap: the next recommended step
  await page.locator('.res-actions').getByRole('button', { name: /volgende stap/i }).tap();
  await page.waitForTimeout(700);
  st = await page.evaluate(() => ({ status: window.__klavio.player?.engine.status, title: document.querySelector('.hud-title span')?.textContent, hands: window.__klavio.player?.engine.options.hands, loop: window.__klavio.player?.engine.options.loop, speed: window.__klavio.player?.engine.options.speed }));
  const s1 = path[1];
  check('results: Volgende stap opens the next path step', st.status === 'ready' && st.hands === s1.hands && st.title === s1.title, `${JSON.stringify(st)} expected ${s1.title}`);
  await tapStart(page);
  await bot(page);
  await readResults(page);
  // Naar het nummer: song page with the step stars on the path
  await page.locator('.res-actions').getByRole('button', { name: /naar het nummer/i }).tap();
  await page.waitForTimeout(900);
  const route = await page.evaluate(() => location.hash || location.pathname);
  await shot(page, 'song-after-steps');
  const best = await progressOf(page, id);
  check('results: Naar het nummer opens the song page', /song|nummer/.test(route) || !!(await page.$('.sd-page')), route);
  check('results: both steps persisted with 3 stars', best[s0.key]?.stars === 3 && best[s1.key]?.stars === 3, JSON.stringify({ [s0.key]: best[s0.key], [s1.key]: best[s1.key] }));
  await ctx.close();
}

async function phaseHints(browser) {
  const { ctx, page } = await newPage(browser, LAND);
  const id = 'builtin-twinkle-twinkle';
  await openPlayer(page, id, { mode: 'learn', hands: 'both', speed: 1, loop: null });
  await tapStart(page);
  await bot(page, { stopAtBeat: 4, maxMs: 30000 });
  // let the engine arrive at the next step and wait without input
  await page.waitForFunction(() => window.__klavio.player.engine.status === 'waiting', null, { timeout: 10000 });
  await page.waitForTimeout(500);
  let h = await page.evaluate(() => ({ tip: !!document.querySelector('.wait-tip') }));
  check('hints: no tip right after arriving', !h.tip);
  await page.waitForTimeout(2600);
  h = await page.evaluate(() => ({ tip: document.querySelector('.wait-tip')?.textContent ?? null }));
  check('hints: after a few seconds the wait tip appears', !!h.tip, JSON.stringify(h));
  await page.waitForTimeout(2000);
  await shot(page, 'hint-level2');
  // wrong note: flash + counter, no advance
  const w = await page.evaluate(async () => {
    const k = window.__klavio;
    const svc = await k.input();
    const f = k.player.engine.frame();
    const exp = [...f.expected];
    const wrong = exp[0] + 1;
    const before = k.player.engine.summary().wrong;
    svc.hub.emit({ type: 'on', midi: wrong, velocity: 0.8, timeMs: performance.now(), source: 'touch' });
    await new Promise((r) => setTimeout(r, 60));
    const key = k.player.engine.frame().userKeys.get(wrong);
    svc.hub.emit({ type: 'off', midi: wrong, velocity: 0, timeMs: performance.now(), source: 'touch' });
    return { before, after: k.player.engine.summary().wrong, key, status: k.player.engine.status };
  });
  check('hints: wrong note is flagged and does not advance', w.after === w.before + 1 && w.key === false && w.status === 'waiting', JSON.stringify(w));
  // combo badge appears after 5 hits in a row
  await bot(page, { stopAtBeat: 16, maxMs: 30000 });
  const c = await page.evaluate(() => ({ combo: document.querySelector('.combo span')?.textContent ?? null, eng: window.__klavio.player.engine.frame().combo }));
  check('hints: combo badge shows the streak', c.combo !== null && Number(c.combo) === c.eng && c.eng >= 5, JSON.stringify(c));
  await shot(page, 'combo');
  await ctx.close();
}

async function phasePerf(browser) {
  const { ctx, page } = await newPage(browser, LAND);
  const id = 'builtin-rondo-alla-turca';
  for (const view of ['waterfall', 'split', 'staff']) {
    await openPlayer(page, id, { mode: 'play', hands: 'both', speed: 1, loop: null, autoplayOtherHand: false });
    await page.evaluate((v) => window.__klavio.player.setView(v), view);
    await tapStart(page);
    const botP = bot(page, { maxMs: 60000 });
    const r = await page.evaluate(async () => {
      const iv = [];
      let last = performance.now();
      const t0 = last;
      while (performance.now() - t0 < 8000) {
        await new Promise((r) => requestAnimationFrame(r));
        const n = performance.now();
        iv.push(n - last);
        last = n;
      }
      iv.sort((a, b) => a - b);
      const q = (p) => iv[Math.min(iv.length - 1, Math.floor(iv.length * p))];
      return { frames: iv.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: iv.at(-1), over33: iv.filter((x) => x > 33).length };
    });
    await botP;
    // draw cost alone (no rAF scheduling): time 200 draws of the current frame
    const drawMs = await page.evaluate(() => {
      const p = window.__klavio.player;
      const f = p.engine.frame();
      const t0 = performance.now();
      for (let i = 0; i < 200; i++) p.stage.draw(f, { hintLevel: 0, waitingSec: 0 });
      return (performance.now() - t0) / 200;
    });
    check(`perf Rondo ${view}: rAF p95 <= 20 ms`, r.p95 <= 20, `frames ${r.frames} p50 ${r.p50.toFixed(1)} p95 ${r.p95.toFixed(1)} p99 ${r.p99.toFixed(1)} max ${r.max.toFixed(1)} >33ms ${r.over33}; draw ${drawMs.toFixed(2)} ms/frame`);
    await closeResultsToHome(page);
  }
  await ctx.close();
}

async function phaseLeak(browser) {
  const { ctx, page } = await newPage(browser, LAND);
  const id = 'builtin-fur-elise';
  const count = () => page.evaluate(async () => (await window.__klavio.input()).hub.listenerCount);
  await openPlayer(page, id, { mode: 'learn', hands: 'both', speed: 1, loop: null });
  await page.evaluate(() => window.__klavio.navigate({ name: 'song', id: 'builtin-fur-elise' }));
  await page.waitForTimeout(400);
  const base = await count();
  const heap0 = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0);
  for (let i = 0; i < 10; i++) {
    await openPlayer(page, id, { mode: i % 2 ? 'play' : 'learn', hands: 'both', speed: 1, loop: null });
    await tapStart(page);
    await bot(page, { stopAtBeat: 2, maxMs: 15000 });
    await page.evaluate(() => window.__klavio.navigate({ name: 'song', id: 'builtin-fur-elise' }));
    await page.waitForTimeout(250);
  }
  const after = await count();
  const left = await page.evaluate(() => ({ player: !!window.__klavio.player, canvases: document.querySelectorAll('canvas').length }));
  const heap1 = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0);
  check('leak: input hub listeners do not accumulate (10x enter/leave)', after === base, `listeners ${base} -> ${after}`);
  check('leak: no player left after leaving', !left.player, JSON.stringify(left));
  log(`heap ${(heap0 / 1e6).toFixed(1)} MB -> ${(heap1 / 1e6).toFixed(1)} MB (no GC forced)`);
  await ctx.close();
}

async function phaseAudio(browser) {
  // AudioContext that never starts (autoplay blocked, no gesture) + wake lock / fullscreen that reject
  const init = () => {
    const Orig = window.AudioContext;
    window.AudioContext = class extends Orig {
      resume() {
        return new Promise(() => undefined); // hangs, like a blocked context on some devices
      }
    };
    Object.defineProperty(navigator, 'wakeLock', { value: { request: () => Promise.reject(new DOMException('denied', 'NotAllowedError')) }, configurable: true });
    Element.prototype.requestFullscreen = function () {
      return Promise.reject(new TypeError('Fullscreen not allowed'));
    };
  };
  const browserNoAutoplay = await chromium.launch({ args: ['--autoplay-policy=document-user-activation-required'] });
  try {
    const { ctx, page } = await newPage(browserNoAutoplay, LAND, init);
    const id = 'builtin-twinkle-twinkle';
    await openPlayer(page, id, { mode: 'listen', hands: 'both', speed: 2, loop: null }).catch((e) => problems.push(`[audio] open: ${e.message}`));
    const state = await page.evaluate(() => window.__klavio.player?.audio.ctx?.state ?? 'none');
    await page.locator('.start-card .fs-btn').tap().catch(() => undefined);
    await tapStart(page).catch(() => undefined);
    await page.waitForTimeout(3000);
    const st = await page.evaluate(() => ({ status: window.__klavio.player?.engine.status, beat: window.__klavio.player?.engine.beat }));
    check('audio: suspended AudioContext + denied wake lock/fullscreen do not break playback', (st.status === 'playing' || st.status === 'finished') && st.beat > 2, `ctx ${state} ${JSON.stringify(st)}`);
    await ctx.close();
  } finally {
    await browserNoAutoplay.close();
  }
}

async function phaseViews(browser) {
  for (const [vp, tag] of [
    [LAND, 'land'],
    [PORT_VP, 'port'],
  ]) {
    const { ctx, page } = await newPage(browser, vp);
    for (const id of SONGS) {
      const info = await songInfo(page, id);
      await openPlayer(page, id, { mode: 'learn', hands: 'both', speed: 1, loop: null });
      // keyboard range covers every note of the song
      const range = await page.evaluate(() => window.__klavio.player.stage.keyboardRange);
      const lohi = await page.evaluate(async (id) => {
        const s = await window.__klavio.repo.getSong(id);
        return [Math.min(...s.notes.map((n) => n.midi)), Math.max(...s.notes.map((n) => n.midi))];
      }, id);
      check(`views ${tag} ${info.title}: keyboard covers the song`, range.low <= lohi[0] && range.high >= lohi[1], `keys ${range.low}-${range.high}, song ${lohi[0]}-${lohi[1]}`);
      await tapStart(page);
      await bot(page, { stopAtBeat: 7, maxMs: 30000 });
      await page.waitForTimeout(250);
      for (const view of ['waterfall', 'split', 'staff']) {
        await page.evaluate((v) => window.__klavio.player.setView(v), view);
        await page.waitForTimeout(120);
        await shot(page, `view-${tag}-${id.replace('builtin-', '')}-${view}`);
      }
      await page.evaluate(() => window.__klavio.player.setView('waterfall'));
      await page.evaluate(() => window.__klavio.navigate({ name: 'home' }, { replace: true }));
    }
    await ctx.close();
  }
}

// ------------------------------------------------------------------------------ main

async function run() {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    const phases = [
      ['learn', phaseLearn],
      ['play', phasePlay],
      ['listen', phaseListen],
      ['loop', phaseLoop],
      ['tempo', phaseTempo],
      ['transport', phaseTransport],
      ['results', phaseResults],
      ['hints', phaseHints],
      ['perf', phasePerf],
      ['leak', phaseLeak],
      ['audio', phaseAudio],
      ['views', phaseViews],
    ];
    for (const [name, fn] of phases) {
      if (!want(name)) continue;
      log(`--- ${name}`);
      try {
        await fn(browser);
      } catch (e) {
        check(`${name}: phase ran without crashing`, false, String(e.stack || e).split('\n').slice(0, 3).join(' | '));
      }
    }
  } finally {
    await browser.close();
  }
}

let crashed = false;
try {
  await run();
} catch (e) {
  crashed = true;
  problems.push(`[crash] ${e.stack || e}`);
} finally {
  server?.kill();
}
const failed = checks.filter((c) => !c.ok);
writeFileSync(join(OUT, 'report.json'), JSON.stringify({ checks, problems }, null, 2));
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed; report in ${join(OUT, 'report.json')}`);
if (problems.length) {
  console.log(`${problems.length} page problem(s):`);
  for (const p of problems.slice(0, 30)) console.log(' -', p);
}
process.exit(crashed || failed.length || problems.some((p) => /pageerror|crash|console/.test(p)) ? 1 : 0);
