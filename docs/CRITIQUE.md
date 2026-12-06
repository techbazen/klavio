KLAVIO SPEC v1.0: COMPLETENESS CRITIQUE

Verification status. No new web searches were possible: the shared budget of 200 WebSearch calls per turn is used up, and a follow-up message can re-run them. firebase.google.com is still unreachable; it needs to be allowed in the session's network settings. What I could check:
- MDN browser-compat-data, fetched via raw.githubusercontent.com:
  - Web MIDI: Chrome Android 43, Firefox Android and iOS not supported. https://raw.githubusercontent.com/mdn/browser-compat-data/main/api/MIDIAccess.json
  - getOutputTimestamp: Chrome Android 57. outputLatency: Chrome Android 102. https://raw.githubusercontent.com/mdn/browser-compat-data/main/api/AudioContext.json
  - Web Bluetooth requestDevice: Chrome Android 56. https://raw.githubusercontent.com/mdn/browser-compat-data/main/api/Bluetooth.json
  - Periodic Background Sync: Chrome Android 80. https://raw.githubusercontent.com/mdn/browser-compat-data/main/api/PeriodicSyncManager.json
  - **Samsung Internet entries in that data are all "mirror" values copied from Chrome, not tested support.** So every "Samsung Internet X+" claim in the spec is inferred and **UNVERIFIED**.
- The local scaffold: /home/user/klavio/vite.config.ts, firebase.json, index.html, package.json, src/core/types.ts, .github/workflows/deploy.yml.

Everything else below is background knowledge and is marked **UNVERIFIED** where it matters.

=== (a) Missing features and flows a real user would expect ===

1. **[MUST] "I want to learn song X" (the core promise).** Most users have no MIDI or MusicXML file, so routing them to external sites is not enough.
   - Add a guided "Zoek een nummer" flow: type a title, deep-link to a musescore.com search and other sources, then an illustrated 3-step Android guide (download → Downloads → back to Klavio's picker).
   - Expectation risk: most copyrighted arrangements on musescore.com need a paid MuseScore Pro download (**UNVERIFIED**). The spec's "20 per day free" applies only to public-domain and original works.
   - Promote C2 "Melodie typen" (note names or do-re-mi) and S4 "record on piano or touch" to v1. They are the only routes that need no file.
2. **[MUST] Format errors and import hygiene.**
   - .mscz (MuseScore's native format, very common) is not handled. It needs a specific message: "Exporteer in MuseScore als MusicXML".
   - Add specific messages for .kar, .gp, .pdf, .mp3, .sib and .xml that is not MusicXML.
   - Detect duplicates via the stored sha256 ("staat al in je bibliotheek").
   - Allow importing several files at once.
3. **[MUST] Automatic fingering.** Finger numbers are on by default for beginners (§2.4, §4.4), but:
   - MIDI has no fingering (§5.1);
   - Makkelijk and Gemiddeld (octave fold, re-quantise, generated left hand) make MusicXML fingering invalid.

   Without an automatic fingering pass (dynamic programming over hand positions), the finger badge is empty for most user songs. Either add the pass or hide the badges when no fingering exists.
4. **[MUST] Pitch spelling for MIDI.** Choosing Cis vs Des, the key signature and accidentals needs a spelling algorithm. Without it, Dutch note names and Notenbalk will show wrong enharmonics.
5. **[MUST, scope risk] Staff from MIDI (M8) is a whole engraving engine:** note values, ties across bar lines, rests, voices, beaming, tuplets. A hand-rolled `staff.ts` underestimates this. Recommendation: export Song → MusicXML and render it with OSMD or Verovio for both the strip and the full page.
   - The quantiser only has 1/8 and 1/16 grids, which destroys triplets, 12/8 and swing (common in pop ballads). Add a 1/12 (triplet) grid and triplet detection.
6. **[MUST] MusicXML coverage gaps:**
   - `<transpose>` (transposing parts give wrong pitches without it);
   - D.S./D.C. al Coda/Fine (common in pop sheets; only "simple repeats and voltas" are specified);
   - implicit pickup measures;
   - multi-part scores where the melody is in a vocal part (let the user pick the melody part);
   - `<harmony>` chord symbols: use them to build the Gemiddeld left hand instead of template matching, and display them;
   - lyrics (COULD).
7. **[MUST] Editing after save:**
   - re-open "Sporen & handen";
   - transpose the whole song;
   - edit BPM and title;
   - delete with a trash bin and undo;
   - reset progress for a song.

   Today only section renaming is a MUST.
8. **[MUST] Account flows.**
   - On a second device, `linkWithPopup` fails with `auth/credential-already-in-use` when the Google account is already linked elsewhere. A sign-in-and-merge-or-discard flow is needed; without it the M2 test ("data on a second device in 10 s") cannot pass.
   - Sign-out.
   - **Delete account and all data** (AVG right to erasure).
   - A **privacy policy** naming the controller and Google as processor, and covering kids' profiles (Dutch age of digital consent is 16, **UNVERIFIED**).
9. **[MUST] Restore from backup.** "Exporteer bibliotheek" exists, but importing that .zip back does not.
10. **[MUST] App lifecycle.**
    - Show a "Nieuwe versie" prompt, deferred while the user is in the player. The scaffold uses `registerType:'autoUpdate'`, which can reload the app mid-session.
    - Show the version number in Over.
    - Call `navigator.storage.persist()` (absent from src) so the local-first IndexedDB data isn't evicted.
11. **[MUST] Interruptions.**
    - Auto-pause on visibilitychange, a phone call or screen-off.
    - A "Tik om verder te gaan" overlay to resume the AudioContext.
    - MIDI unplugged mid-song: pause, show a toast, offer touch.
    - Headphones plugged or unplugged (route change): switch to that route's latency profile.
12. **[MUST] Sound check.** Play a first-run test tone with a "zet je mediavolume hoger" hint. Separate volumes for piano, metronome, accompaniment and master.
13. **[MUST] Diagnostics, because the builder has no device.**
    - "Stuur diagnose": device info, frame-time stats, latency, a ring buffer of MIDI and mic events, import errors and uncaught errors, exported as JSON through the share sheet.
    - FPS overlay toggle.
    - There is no Crashlytics for web, so keep a local error log.
14. **[MUST] Wide-range songs.** The 4-octave panning window (§4.3) cannot show both hands when they are more than 4 octaves apart (common in Origineel classical).
    - Add a full-88 compact keyboard option (about 24.6 px white keys at 1280).
    - Add off-screen arrows at the edges for target notes outside the window.
15. **[MUST] Layout states the spec does not cover:**
    - real usable height of about 650–720 px in a non-installed Chrome tab with the One UI taskbar (not 800);
    - Samsung split-screen and pop-up view (a narrow window would wrongly show "Draai je tablet");
    - DeX;
    - S Pen (`pointerType 'pen'`);
    - portrait for browse and import screens (couch use);
    - empty, loading, error and offline states for every screen, plus an always-visible sync status.
16. **[SHOULD] Practice extras.**
    - "Vrij spelen" (free play with keyboard visualisation and recording).
    - A per-song progress history graph ("see real progress", persona Sanne).
    - Lyrics and chord display.
17. **[SHOULD] Practice reminders.** Simply relies on reminder notifications, and Spark has no Cloud Functions to send push. Options: Periodic Background Sync (Chrome Android 80+, installed PWAs only, engagement-gated, **UNVERIFIED** in practice) to show a local notification, or an .ics calendar export.
18. **[MUST] Hardware setup guidance.**
    - USB-MIDI occupies the Tab's only USB-C port, so it cannot charge during long sessions. Recommend a USB-C hub with Power Delivery passthrough.
    - Many current digital pianos are also USB-audio devices. Android may then route app audio (and maybe mic input) to the piano, which changes latency and silences the tablet speaker. Detect this and explain it (**UNVERIFIED** per model).
19. **[MUST] Setup steps missing from §0:**
    - Choose the Firestore location in the EU at creation (e.g. europe-west4 or eur3); it cannot be changed later.
    - `firestore.rules` and `firestore.indexes.json` don't exist, but `firebase.json` references them, so `firebase deploy` will fail.
    - The CI workflow (action-hosting-deploy) deploys Hosting only; rules are never deployed. Add `firebase deploy --only firestore:rules,firestore:indexes`.
    - A database created in "test mode" is world-writable for 30 days.
    - Preview expiry is inconsistent: §0 says 30 days, deploy.yml says 14 days.
20. **[MUST] Google sign-in on preview URLs.**
    - Preview-channel domains likely need adding to Auth → Authorized domains (**UNVERIFIED**).
    - With `authDomain` set to the app's own web.app domain, `https://<project>.web.app/__/auth/handler` must be in the OAuth client's redirect URIs.

    Otherwise M2 linking fails on the very URL the user tests.
21. **Interim test environment (the user asked for one as soon as possible).** Nothing can be shared until the Firebase project exists. The scaffold already supports `PREVIEW=1` (a build without the service worker), which could go to any static host available now for visual review. MIDI, mic and fullscreen will probably be blocked in a sandboxed iframe (**UNVERIFIED**). Tell the user this explicitly.

=== (b) Claims that look technically wrong or risky ===

1. **§7.5 rules are broken.** Firestore rules are OR-ed: if any matching rule allows a request, it is allowed (background knowledge; the docs page was unreachable).
   - `match /users/{uid}/{document=**}` also matches songs, songFiles and `songs/{id}/chunks`, so the size checks are bypassed.
   - Fix: list each subcollection explicitly (profiles, progress, sessions, devices, chunks) with type and size validation, and no catch-all.
2. **Spark quotas are per project.** Every user and every preview shares the same quotas: about 20k writes/day and 360 MB/day of Hosting transfer (**UNVERIFIED**). Anonymous accounts plus open per-uid writes let a bot or one runaway sync loop exhaust the day for everyone.
   - Add App Check (reCAPTCHA).
   - Throttle writes on the client.
   - Restrict the API key to the hosting referrers.
3. **Self-hosting SplendidGrandPiano (S11) contradicts §7.9.** Tens of MB against 360 MB/day of transfer won't fit. Serve it from a free CDN (e.g. jsDelivr from npm or GitHub) or stay on the 2 MB set.
4. **Sync design (§7.7).**
   - Last-write-wins on a client `updatedAt` breaks with clock skew; incremental pulls need server timestamps.
   - Purging tombstones after 30 days brings deleted songs back on devices offline longer than that.
   - "Second device within 10 s" needs realtime `onSnapshot`, not pull-on-start.
   - Keeping both Dexie and the Firestore cache is a lot of complexity for one maintainer. Consider Firestore persistentLocalCache for metadata and Dexie only for blobs.
   - Progress keys use section ids. If `analysisVersion` recomputes sections or the user moves boundaries, progress is orphaned. Use stable section ids or a migration.
5. **Anonymous auth.** With the Identity Platform upgrade, there is an optional 30-day auto-delete for anonymous accounts (**UNVERIFIED**). Make sure it stays off, and nudge to link Google again later (e.g. on day 7), not only after the first import.
6. **PWA and manifest.**
   - §7.8 doesn't match vite.config.ts: the scaffold has separate maskable icons (good) but no share_target, and it uses generateSW while the spec requires injectManifest.
   - Don't use "any maskable" as a combined purpose.
   - `accept ["*/*"]` makes Klavio appear in every share sheet. List the MIDI and MusicXML MIME types and extensions instead.
   - A share POST that arrives before the service worker controls the page hits the Hosting rewrite (**UNVERIFIED** behaviour).
7. **Browser support.**
   - "Chrome 124 permission prompt for all of Web MIDI" was not re-verified (**UNVERIFIED**).
   - Samsung Internet support for Web MIDI, Web Bluetooth, wake lock and share target comes only from mirrored data (**UNVERIFIED**).
   - Chrome on large tablets defaults to a desktop user agent: never sniff the user agent, feature-detect instead.
   - The forced dark modes ("darken websites" in Chrome and Samsung Internet) may invert the paper chrome. index.html has no `<meta name="color-scheme">`. Add one and test with dark mode on (**UNVERIFIED**).
8. **Gesture conflicts with the touch keyboard.** In fullscreen, a bottom-edge swipe reveals navigation or goes home, and side-edge swipes trigger back; both send `pointercancel`. The keyboard sits on the bottom edge.
   - Keep about 24 px or more of inset at the bottom.
   - Treat `pointercancel` as note-off.
   - Ask for confirmation on back during play.
9. **Touch-to-sound ≤60 ms (§7.10) is probably infeasible** in an Android browser (touch pipeline plus Chrome output buffering). Set a measured target instead.
   - Bluetooth headphones (about 150–300 ms, **UNVERIFIED**) make touch mode and Meespelen unusable. Show a hard warning, not a hint.
10. **Mic risks.**
    - Opening the mic while a Bluetooth headset is connected can switch Android to the low-quality headset profile (HFP/SCO) and use the headset mic (**UNVERIFIED** on the Tab).
    - The §6.5 hop maths assumes 48 kHz. Use `ctx.sampleRate`, since 44.1 kHz is possible.
    - Below C3 the 8192-sample window means ≥170 ms of feedback delay.
    - The targets (≥95% singles, ≥85% triads, ≤2% false) are aggressive for a hand-built DSP engine with no ground-truth corpus yet. Label mic as "beta" and lead with MIDI.
11. **Leren rules contradict each other.** M9 says "never advances until every note is satisfied", but §6.5 allows n−1 of n in Soepel and M11(d) adds Doorgaan.
    - Define the precedence.
    - Define chord acceptance for MIDI (held together vs pressed in sequence within a window).
    - Define what happens to a held-over note with the same pitch.
12. **MP3 samples carry encoder start-up silence** (tens of ms). Unless it is trimmed, it adds latency to every note and skews the audio-visual sync. Trim on load or use trimmed Opus or WAV.
13. **Canvas load.** A full-screen canvas at DPR 1.8–2 (3.3–4 Mpx) with glow at 90 Hz on mid-range Tabs (S10 FE, A9+) is unproven.
    - First fallback: adaptive render resolution (draw the highway at DPR 1–1.5).
    - Low-end 60 Hz Tabs (A9/A8) are not in the targets at all.
14. **Scaffold drift still open:**
    - `DEFAULT_SETTINGS` hand colours (#38BDF8 / #FB7185);
    - `PracticeMode` lacks 'perform';
    - `StepKey` is a plain string;
    - `Permissions-Policy` lacks `bluetooth=(self)`.

    Versions (firebase ^13.4.0, vite ^8.4.1, react ^19.3.1) do resolve in node_modules. OSMD 3.0 and its publication date are **UNVERIFIED**.
15. The streak timezone is hard-coded to Europe/Amsterdam. Use the device timezone.

=== (c) 10 quality bars for "very high quality and usable" on a Galaxy Tab (testable) ===

1. **Onboarding.** On a fresh install, a first correct sounding note within ≤60 s and ≤4 question screens. 3 of 3 non-technical testers manage it without help.
2. **Import.** Corpus of ≥30 real files: ≥10 MuseScore 4 .mxl, ≥10 internet pop MIDIs, ≥5 performed MIDIs, ≥5 broken or unsupported (.mscz, .pdf, .mp3).
   - 0 crashes or hangs; every failure shows a specific Dutch message.
   - ≥90% of valid files are playable with correct hands and no manual fixes.
   - Note count within ±1% of MuseScore.
   - Import p95 ≤3 s on the Tab.
3. **Rendering.** In-app frame meter, 3-minute song with ≥2,000 notes, both hands, particles on, on the user's Tab: p95 frame ≤16.7 ms, ≤0.5% of frames >33 ms, 0 stalls >100 ms.
4. **Latency and sync.**
   - MIDI `event.timeStamp` → key lit: p95 ≤20 ms (logged).
   - After calibration, the "Speel mee op de klik" median error is ≤±15 ms (SD ≤25 ms) for MIDI and touch.
   - Auto-played audio vs the now-line: within ±20 ms, from `getOutputTimestamp` logs.
5. **Leren correctness.** Playwright with mocked MIDI over the whole corpus:
   - 100% advance only on complete chords and never on wrong notes;
   - Doorgaan always available within 2 failed attempts;
   - 0 false "Fout" on sustained, pedalled or held-over notes;
   - a scripted perfect run gives 100% and 3 stars;
   - a scripted +150 ms run gives the documented star level.
6. **Mic (Appendix B protocol, acoustic piano, quiet room).**
   - Singles C3–C6 ≥95% detected; triads ≥85%; false "Fout" ≤2%.
   - With the speaker playing the other hand at 50%: false triggers ≤3%.
   - The "gehoord" pill is correct for ≥95% of single notes.
7. **Data safety.**
   - Airplane mode, cold start from the home-screen icon: open a song, finish a step, the result is saved.
   - After reconnecting, it shows on a second device within 30 s.
   - Clear site data, sign in with Google: 100% restored.
   - Export → import round-trip is lossless.
   - An app update never loses an attempt in progress.
8. **Installed app, in both Chrome and Samsung Internet.**
   - Installs and launches fullscreen and landscape with no browser UI.
   - The screen stays on for 10 minutes without touch.
   - Back or edge gestures never discard an unsaved attempt.
   - Updates never reload during play.
   - No clipped controls in split-screen or at viewport heights of 650–800 px.
9. **Visual legibility and accessibility at 70 cm.**
   - Automated DOM audit: 0 text <18 px, 0 touch targets <48 px.
   - 5 testers identify the target key in ≤0.5 s.
   - Every feedback state is distinguishable in deuteranopia, protanopia and greyscale screenshots.
   - Reduced motion shows no particles or shake.
   - A Playwright screenshot of every screen and state at 1280×800 and 1024×600 shows 0 overflow.
10. **Completeness and stability.**
    - NL/EN key diff = 0, plus a lint against hard-coded strings.
    - 30-minute session: 0 uncaught exceptions, heap ≤300 MB, ≤10% growth.
    - Every screen has empty, loading, error and offline states.
    - The CI licence check finds no GPL or AGPL code in the bundle.
    - The Firestore rules unit tests (emulator) prove cross-user reads and writes, and oversize payloads, are denied.

Relevant files: /home/user/klavio/vite.config.ts, /home/user/klavio/firebase.json, /home/user/klavio/index.html, /home/user/klavio/.github/workflows/deploy.yml, /home/user/klavio/src/core/types.ts, /home/user/klavio/src/core/contracts.ts