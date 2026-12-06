# Klavio: Product & Design Spec v1.0 (December 2026)

**Product:** a tablet-first PWA on Firebase (Hosting, Auth, Firestore, all on the free Spark plan). Users add **their own songs** and learn to play them on a real piano or an on-screen keyboard, inspired by Simply Piano.
**Target device:** Samsung Galaxy Tab in landscape. Chrome is the primary browser; Samsung Internet is secondary.
**UI language:** Dutch by default (informal "je"), with English as an option.
**Codebase:** a scaffold already exists at `/home/user/klavio`: Vite + React 19 + TypeScript, core types in `src/core/types.ts`, a canvas stage in `src/render/stage.ts`, and an audio sampler in `src/audio/*`. This spec is aligned with that scaffold; deviations are listed in §7.13.

**Conventions:**
- **UNVERIFIED** means one of: only one third-party source, conflicting sources, background knowledge not re-checked in this session, or behaviour that needs testing on a device.
- Tags such as `[sp-library]` refer to URLs in Appendix C.

---

## 0. Access and verification gaps (please tell the user)

1. **Sites I could not reach.** These hosts are outside this cloud session's allowed network domains, so WebFetch could not resolve them:
   - piano-help.hellosimply.com, musicradar.com, medium.com, caniuse.com, developer.chrome.com, arxiv.org, synthesia.app, pianistscompass.com, pianodreamers.com, unstar.app, archive.org, bitmidi.com, and (in this synthesis step) firebase.google.com.
   - smpldsnds.github.io and tonejs.github.io returned a proxy 403.

   Facts from these sites come from search-result snippets, not the full pages. To verify them, the user has to allow these hosts in the session's network settings.
2. **Web search budget used up.** The shared WebSearch budget (200 calls per turn) ran out before this synthesis. My two verification searches (Firebase Spark quotas, and the Cloud Storage / Blaze rule) were refused. The Firebase numbers in §7.9 therefore come from background knowledge and are **UNVERIFIED**. A follow-up message can re-run those searches.
3. **No device or hardware.** I have no Galaxy Tab, piano, MIDI keyboard or microphone. All of the following stay **UNVERIFIED** until the user runs the checklist in Appendix B:
   - Web MIDI on Samsung Internet, and BLE-MIDI
   - audio input and output latency
   - microphone detection accuracy
   - fullscreen and orientation lock
   - the real CSS viewport and devicePixelRatio
4. **No Firebase project or credentials.** `/home/user/klavio/.firebaserc` has `{ "projects": {} }`. To deploy, the user must:
   - create a Firebase project on the Spark plan;
   - enable Anonymous and Google sign-in, and Firestore;
   - then either deploy themselves (`firebase deploy`) or give a CI token or service-account key through the secure credential flow (never in chat).
5. **No access to the Simply Piano app itself.** Its scroll direction, exact palette, typography, results screen and current mistake thresholds could not be observed, so they are **UNVERIFIED**.

**Test environment to share with the user.** Once the Firebase project exists:
- Every build can go to a Hosting preview channel: `firebase hosting:channel:deploy preview --expires 30d`. This gives a URL like `https://<project-id>--preview-<hash>.web.app` that can be opened directly on the Tab.
- Production lives at `https://<project-id>.web.app`.
- Preview channels on the Spark plan are background knowledge and **UNVERIFIED** this session.

**Working name.** **Klavio**, from "klavier"; it is already the repo and package name. Alternatives:
- "Notenregen" ("note rain"): very visual and Dutch, but awkward in English.
- "Toetsenlicht" ("key light").
- "Speelmaatje" (kid-oriented).
- "Pianopad".

Recommendation: keep **Klavio** as the app name and call the falling-notes view **"Notenregen"**. I have not checked for a trademark or app-store clash for "Klavio" (search budget), so that is **UNVERIFIED**; check it before any public release.

---

## 1. Simply Piano: what it does well and where it falls short

### 1.1 Key facts
- **Platforms and company.** Native iOS/Android app by Simply Ltd (formerly JoyTunes, renamed Simply in 2022) [aleph-rebrand]. Runs on Android 6+. There is no web or desktop version, and Chromebooks are "not fully supported" [sp-os].
- **Closed library.** There is a closed, licensed library. The only option for a missing song is "Request a song"; licensing a request "can take several months", is sometimes refused, and individual requests are not tracked [sp-library]. Reviews in 2026 cite 5,000+ songs; older reviews say 100+ (counts **UNVERIFIED**) [learnopoly]. Arrangements come in up to 3 levels [sp-sheet].
- **Curriculum.** Piano Basics (free) → Essentials I → a split into the Soloist path or the Chords path → Lead Sheets → Intermediate I–IV, Classical, Pre-Advanced. Each course has about 12 lessons of 10–15 minutes [sp-paths][pianodreamers].
- **Lesson loop.**
  1. Intro video.
  2. **Static** stages: the app waits for the note, and the correct key lights up yellow after hesitation or a wrong note.
  3. **Moving** stages: the score scrolls under a cursor over a backing track.
  4. The full piece [sp-basics][sp-play].
- **Feedback colours.** BLUE = correct without a hint; YELLOW = correct after a hint; RED = wrong (moving stages only); GREY keys = what the app hears [sp-basics].
- **Practice mode.** In Song Library 3.0 it switches on automatically after the 2nd mistake (much slower, with a metronome). The exact thresholds are **UNVERIFIED** [sp-blog-library][knowyourinstrument].
- **Pause menu.** On iOS it offers Speed, Hands (L/R/both), Practice mode and Metronome. On **Android it only has Play / Menu / Tempo** [sp-menu]. The sheet-music Play/Feedback modes and kids' XP are iOS-only [sp-play][sp-xp].
- **Scoring and retention.** Up to 3 stars per song [sp-stars]. A **weekly** streak with streak freezes, earning +1 freeze per 5 consecutive weeks [sp-streak]. 5-minute workouts [sp-workouts], challenges and badges [sp-challenges], and up to 5 profiles [sp-profiles].
- **Recognition engine.** MusicSense runs on the device. Each frame it outputs an 88-key activity vector and matches it against the expected notes, handling chords of up to 5 notes [joytunes-musicsense] (read via snippets only). A Simply patent covers choosing microphone and speaker settings per device based on other users' data [patent-crowd].
- **Microphone advice from Simply itself.** Use headphones, tune the piano to A440, practise in a quiet room, keep the mic uncovered, and use MIDI for "100% recognition" [sp-mic-tips][sp-cant-hear]. On Android, USB-MIDI works via OTG [sp-usb-android][sp-android-midi]. The Bluetooth-MIDI article is iOS-only [sp-bt].
- **Price.** About $17.90/month or $169.90/year for one person; about $23.90/month or $209.90/year for a family. Prices vary by store and country [pianostartguide]. The trial is 7 days in some sources and 14 in others (conflicting, **UNVERIFIED**).

### 1.2 Strengths we keep

| Strength | Evidence | What Klavio copies |
|---|---|---|
| Playing real notes within minutes; few onboarding questions | [growthwaves][musicradar-sp] | ≤4 onboarding screens; first sounding note in ≤60 s |
| Learn notes without time pressure first, then add rhythm | [sp-basics][sp-play] | Modes: Leren (waits for you) → Meespelen (timed) → Optreden (performance) |
| Instant, simple per-note colour feedback | [sp-basics] | Light-based feedback; the key glows on the same frame |
| Hints on hesitation, slow-down after mistakes | [learnopoly][sp-blog-library] | Escalating hints + an *offered* (not forced) "Slimme coach" (smart coach) |
| Songs split into sections, then the whole song | [sp-library] | Sections generated automatically; a learning path per section |
| Game feel: stars, weekly streak, celebrations | [sp-stars][sp-streak][sp-challenges] | Same model, kept tasteful for adults |
| Family profiles | [sp-profiles] | Up to 5 profiles with a Netflix-style picker |

### 1.3 Shortcomings, which are our opportunities

| Gap | Evidence | Klavio's answer |
|---|---|---|
| **No importing of your own songs**; the library is closed, licensed and simplified | [sp-library][songscription-alt][pianistscompass-sp] | Import MIDI and MusicXML as the hero feature, plus automatic Easy/Medium/Original levels |
| Mic mode mishears notes, especially chords and repeated chords | [trustpilot-joytunes][pianistscompass-sp][violetrecording] | MIDI as first-class input; a calibrated, score-informed mic engine; a live "heard" display; a never-get-stuck escape |
| Loose timing: playing early or late still earns all-correct notes and 3 stars | [knowyourinstrument][americansongwriter] | Pitch and timing scored separately; early/late chevrons; strictness setting; a timing graph |
| Backing track can't be turned off; no zoom; no small-section selection; course ceiling | [musicradar-sp][pianistscompass-sp][pianoers-sp] | Per-part mixer, free A-B loop, pinch zoom; no content ceiling, since you bring your own music |
| Android gets fewer features (pause menu, sheet mode, XP) | [sp-menu][sp-play][sp-xp] | Full feature set on Android; built tablet-first |
| Learners follow the scrolling cue and finger numbers instead of reading | [staffreader][knowyourinstrument] | Staff view and a "Beide" split view; reading aids fade as mastery grows |
| Subscription and billing distrust (Trustpilot 2.3–2.5) | [trustpilot-joytunes][unstar] | No paywall, no forced sign-up, data never lost, export available |

### 1.4 Competitor landscape (what to borrow)

- **Synthesia**
  - MIDI import, and MusicXML since v10.8.
  - Left hand blue / right hand green; finger numbers 1–5.
  - Label systems: letters, fixed and movable solfège, "only on my notes".
  - Waits for the note; the app plays the other hand.
  - Weaknesses: doesn't teach reading; small touch keys on mobile [synthesia-labels][synthesia-hands][pianoers-synthesia].
- **Piano Marvel**
  - Uploads MIDI, MusicXML and audio.
  - "Slicing" into bar ranges, each with its own tempo and hands.
  - Wait mode plus a 0–100% assessment that tells a wrong pitch apart from the right pitch at the wrong time.
  - Weaknesses: dated UI; MuseScore MusicXML sometimes renders garbled [pianomarvel-uploads][pianomarvel-play][musescore-garbled].
- **flowkey**
  - Loop down to 1 bar, wait mode, slow motion, hands separately.
  - Songs disappear when their licences expire [flowkey-trustpilot].
- **Skoove**: one staff line at a time; the playhead only moves on a correct note [skoove-review].
- **Yousician**
  - Notation-view ladder: Enhanced → Falling notes (left hand blue, right hand purple; block length = note length) → Coloured sheet → Standard.
  - 1–3 stars per part [yousician-notation][yousician-score].
- **Melodics**: green = perfect, orange = early, purple = late; streak after 4 perfect notes; stars at **50/75/90%** [melodics-scoring].
- **Playground Sessions**: users complain about latency and about timing "yellow" notes that are too strict [playground-trustpilot].
- **La Touche Musicale**: MIDI import on the web version only; warns that MIDI files often don't separate the hands [ltm-import].
- **PianoVision** (Meta Quest): notes fall onto the real keys; custom import with sectioning and fingering [pianovision].
- **PianoBooster** (GPL): "follow you" mode, where the accompaniment waits for the player [pianobooster]. **Neothesia** (GPL) [neothesia]. Use for ideas only, never their code.
- **Web proof-of-concepts:**
  - Piano: Soloist (PWA, MusicXML/MIDI with synced score) [pianosoloist]
  - midipiano.app (A-B loop, wait mode) [midipiano]
  - Falling Notes (MIT) [fallingnotes]
  - a DEV write-up using OpenSheetMusicDisplay (OSMD) [dev-osmd-player]
  - Soundslice (loops, OMR) [soundslice]
- **Research:**
  - The P.I.A.N.O. study (56 participants): piano-roll notes aligned with the keys gave faster learning and lower cognitive load than sheet music [piano-paper].
  - Visualising "unhearable" playing patterns helps learners reflect [unhearable].
  - Apps rarely give detailed feedback on missed or extra notes [aaai-feedback].

### 1.5 Positioning and design principles
**Positioning:** "Simply Piano's polish and motivation, Synthesia's freedom and Piano Marvel's practice tools, for *your own* songs. Tablet-first, free, private."

1. **Any song, your way.** Import is the hero; a user's own songs are never locked.
2. **Playing within 60 seconds.**
3. **Light is the feedback.** Glow, sparks and colour carry meaning; text stays minimal.
4. **Never stuck.** There is always a way forward: an easier level, a slower tempo, a skip.
5. **Honest feedback.** Pitch and timing are scored separately, and the app shows *where* things went wrong.
6. **From watching to reading.** Aids are optional and fade out.
7. **Calm and trustworthy.** No paywall, no dark patterns, and data is never lost.

---

## 2. Users, context and flows

### 2.1 Personas (names invented)
- **Sanne, 41, returning adult.** Has a digital piano with USB and MuseScore files of film and pop songs. Practises 15 minutes in the evening and wants to see real progress.
- **Daan, 9.** Cannot read music yet and loves stars. Uses the touch keyboard or the family's acoustic piano (mic). Needs big labels and a kids theme.
- **Mark, 55.** Acoustic upright, no MIDI, classical pieces. Relies on microphone mode, so he needs calibration he can trust.

### 2.2 Device and physical context
- The Tab stands on the music rest, about **60–80 cm** from the eyes. The user's gaze moves between the keys and the screen, so:
  - the **target key must be the strongest visual element**;
  - colours must be identifiable at a glance.
- **Reference viewport:** 1280×800 CSS px (16:10). Layouts are fluid from 1024 to 1600 px wide.
- **Display facts:** Tab S10 FE is 10.9" 2304×1440 at 90 Hz; S10 FE+ is 13.1" 2880×1800 at 90 Hz [samsung-tab][gsmarena-s10fe].
- **The real viewport and DPR must be measured** (`innerWidth`, `innerHeight`, `devicePixelRatio`). Chrome on premium tablets may default to desktop mode [androidcentral-desktop][mdn-dpr].

### 2.3 Screen map
```
Start ─► Profielkeuze ─► Home (Vandaag + Mijn nummers)
                          ├─► Nummer toevoegen (wizard B1–B5)
                          ├─► Nummer (song detail + leerpad) ─► Oefen-instellingen ─► Speler ─► Resultaat
                          ├─► Voortgang (stats, badges, kalender)
                          ├─► Startcursus (SHOULD)
                          └─► Instellingen (Verbinden · Weergave · Geluid · Profiel · Account & sync · Over/licenties)
```

### 2.4 Flow A: first launch to first notes (≤60 s, ≤4 question screens)
- **A1 Welcome.** A 1.2 s logo animation, "Leer jouw favoriete nummers spelen" (learn to play your favourite songs), and a big **[Start]** button. The tap does three things:
  - unlocks the AudioContext;
  - requests fullscreen + landscape lock (§7.8);
  - starts anonymous Firebase sign-in silently. There is no account screen.
- **A2 "Hoe heet je?"** (what's your name?): a name, 1 of 12 avatars (animals and instruments), 1 of 6 profile colours, and an optional "Kinderprofiel" (kids profile) toggle.
- **A3 "Hoeveel speel je al?"** (how much do you play?): three big illustrated cards, *Nooit gespeeld* (never played) / *Een beetje* (a little) / *Ik kan noten lezen* (I can read music). The answer sets the defaults below.
- **A4 "Waarop speel je?"** (what do you play on?): *Digitale piano (USB/Bluetooth-MIDI)* / *Akoestische piano (microfoon)* / *Alleen het scherm* (screen only). The connection test runs inline:
  - "Speel een C" (play a C): an animated keyboard with middle C pulsing gold.
  - Success: the key glows in the right-hand colour, sparks fly, a C–E–G chime plays and "Gelukt!" (done!) appears.
  - MIDI: `requestMIDIAccess` runs on the tap, with a 5 s timeout.
  - Mic: an explanation comes first, then the permission prompt, then 2 s of silence for the noise floor, then C4.
- **A5 First song.** The built-in "Altijd is Kortjakje ziek" (Easy, right hand only) opens in **Leren** mode. On finishing, the results screen appears and the "Eerste noten" (first notes) badge is awarded. The user then lands on Home with the hero card **"+ Voeg je eerste eigen nummer toe"** (add your first own song).

| Default set at A3 | Nooit gespeeld | Een beetje | Ik kan noten lezen |
|---|---|---|---|
| Song level | Makkelijk (easy) | Gemiddeld (medium) | Origineel (original) |
| View | Notenregen | Notenregen | Beide |
| Note names | on blocks + keys | keys only | off |
| Finger numbers | on | on | off |
| Hint delay | 1.0 s | 1.5 s | 3 s |
| Start tempo | 60% | 75% | 90% |
| First mode | Leren | Leren | Meespelen |
| Timing strictness | Soepel (lenient) | Normaal (normal) | Normaal |

### 2.5 Flow B: add a song (wizard; ≤90 s for a clean MusicXML file)
- **B0 Entry points:** the hero card on Home; the "+" card in the library; the Android share sheet (share_target, SHOULD); drag and drop.
- **B1 "Hoe wil je een nummer toevoegen?"** (how do you want to add a song?). Six large cards:
  - *Bestand kiezen* (choose a file: MIDI, MusicXML)
  - *Opnemen op je piano* (record on your piano, SHOULD)
  - *Melodie typen* (type a melody, COULD)
  - *Uit een opname/MP3, experimenteel* (from a recording, COULD)
  - *Ik heb alleen PDF / foto / YouTube* (I only have PDF / photo / YouTube; opens guidance)
  - *Ingebouwde bibliotheek* (built-in library)

  The footer has a "Zo vind je nummers" (how to find songs) panel and a rights note: "Voeg alleen bestanden toe die je mag gebruiken; alleen voor eigen oefengebruik" (only add files you're allowed to use; for your own practice only).
- **B2 Processing** (runs in a Web Worker). Animated checklist lines tick off one by one: "Noten lezen… Handen verdelen… Delen maken… Moeilijkheid bepalen…" (reading notes… splitting hands… making sections… estimating difficulty…). Takes about 1–3 s.
- **B3 "Sporen & handen"** (tracks & hands):
  - Each track shows an instrument icon, name, note count, a range bar on a mini keyboard, and a role chip: R / L / Splitsen (split) / Negeren (ignore).
  - Warnings: "beide handen op één spoor" (both hands on one track), "geen pianospoor" (no piano track), "drumspoor genegeerd" (drum track ignored).
  - A full-width piano-roll overview of the whole song is coloured by hand, with a **draggable split line** on the keyboard. A "Handen omwisselen" (swap hands) button is available.
  - Auto-skipped when MusicXML has 2 staves; a confirmation chip is shown instead.
- **B4 "Voorbeeld"** (preview):
  - A 15 s audio + visual preview in Notenregen.
  - Level toggle Makkelijk / Gemiddeld / Origineel to hear each simplification.
  - For performed MIDI: "Ritme rechttrekken: uit / 1/8 / 1/16" (straighten rhythm: off / 1/8 / 1/16) with a before/after view.
  - Detected BPM, editable, with tap-tempo.
- **B5 "Details":**
  - Title (prefilled), artist.
  - Cover hue slider with a live cover preview.
  - Genre chips.
  - Section blocks preview.
  - **[Opslaan]** (save) → celebration ("Nummer toegevoegd!" plus a badge the first time) → song detail.
- **Errors** are friendly and in Dutch, with the reason and "Wat nu?" (what now?) tips:
  - geen noten gevonden (no notes found)
  - alleen drums (drums only)
  - bestand beschadigd (file damaged)
  - te groot (too large; over 2 MB or 20k notes)
  - The app never crashes on bad input.

### 2.6 Flow C: learn it (learning path)
**Song detail** shows the path for the selected level. For each section:
1. *Luisteren* (listen; optional, no stars)
2. *Rechterhand – Leren* (right hand, learn)
3. *Linkerhand – Leren* (left hand, learn)
4. *Samen – Leren* (both hands, learn)
5. *Meespelen 70%* (play along at 70%)
6. *Meespelen 100%*

After the sections: *Delen samenvoegen* (join sections, e.g. 1+2, 3+4; SHOULD) → *Hele nummer – Meespelen* (whole song) → *Optreden* (performance).

- Steps for a hand with no notes are skipped. On Makkelijk the path is: Luisteren → RH Leren → RH 70% → RH 100% → Optreden.
- The **recommended next step** pulses, and a big **[Start]** button runs it. Any step can be tapped; nothing is hard-locked.
- In the player: count-in → play → step results (§4.10) → "Volgende stap" (next step).
- **Slimme coach (SHOULD).** After 3 errors in the same section during Meespelen, a toast asks "Zullen we dit stukje langzamer oefenen?" (shall we practise this part slower?) with [Ja, langzamer] / [Nee].
  - "Yes" loops the trouble bars at −20% tempo in Leren mode.
  - After 2 clean passes, tempo goes up +10% per clean pass until the target is reached.
  - A tempo badge animates every change.

### 2.7 Flow D: master it
- **Optreden** (performance): the full song at the selected level, 100% tempo, no hints, no waiting, no loop.
  - ≥2 stars earns a **silver crown** ("Gemeesterd!", mastered); 3 stars earns a **gold crown**.
- After that, the app suggests the next level ("Probeer Gemiddeld!", try Medium!). A short animation shows the added left-hand notes popping in.
- **Mastery %** per level = stars earned ÷ maximum stars over all path steps. It is shown as a ring on the song card.

### 2.8 Flow E: daily return
- Launch → profile picker (skipped if there is only 1 profile) → Home **"Vandaag"** (today):
  - daily-goal ring;
  - **"Verder met …"** (continue with …), which resumes the exact step;
  - Dagelijkse workout (daily workout, SHOULD);
  - streak status ("Nog 1 sessie voor je weekreeks", 1 more session for your weekly streak).
- At the end of a session the XP bar and the ring animate.

### 2.9 Screen specs (1280×800 reference)

**Profielkeuze (profile picker).**
- Dark stage background.
- Up to 5 avatar circles, 160 px each, with names below in 20 px type, plus "+ Profiel".
- Long-press an avatar to edit it.
- If a kids profile tries a destructive action (deleting songs or profiles), a parent gate asks the user to hold a button for 2 s.

**Home.** Light "paper" chrome.
```
┌──────────────────────────────────────────────────────────────────────────────┐
│ [avatar Sanne v]  Goedemiddag, Sanne!        [vlam] 6 wk  [Niveau 7 ===]  [*] │ 64
├────────────────────────┬─────────────────────────────────────────────────────┤
│ VANDAAG          (360) │ Mijn nummers   [Alle][Bezig][Geleerd][Fav][Ingebouwd]│
│ (O) 6/10 min dagdoel   │                                        [zoek.......]│
│ ┌────────────────────┐ │ ┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐         │
│ │ > Verder met       │ │ │   +    │ │ cover  │ │ cover  │ │ cover  │  280x220│
│ │   Fur Elise, Deel 3│ │ │ Nummer │ │ Für    │ │        │ │        │         │
│ └────────────────────┘ │ │toevoegen│ │ Elise  │ │        │ │        │         │
│ ┌────────────────────┐ │ └────────┘ └────────┘ └────────┘ └────────┘         │
│ │ Dagelijkse workout │ │ ┌────────┐ ┌────────┐ ...                           │
│ │ 3 lastige stukjes  │ │                                                     │
│ └────────────────────┘ │                                                     │
│ Startcursus 2/6  >     │                                                     │
└────────────────────────┴─────────────────────────────────────────────────────┘
```
- The grid has 4 columns of 280×220 cards with 24 px gaps.
- The first card is always "+ Nummer toevoegen", with a dashed 2 px border and a 64 px plus.

**Nummer (song detail).**
- Left 40%:
  - cover 360×240;
  - title (32 px), artist;
  - difficulty as 1–5 key icons;
  - length, BPM, key;
  - a level selector (Makkelijk / Gemiddeld / Origineel) showing each level's best stars and crown.
- Right 60%: the **leerpad** (learning path), a winding route of glowing nodes.
  - Each section is a node 88 px wide with 3 step pips (R, L, Samen); each pip has 0–3 stars.
  - The route ends in "Hele nummer" and "Optreden" (a crown node).
- Bottom bar (72 px): **[Luisteren] [Leren] [Meespelen]** plus "Oefen-instellingen" (practice settings). The recommended step pulses with a 1.2 s ring.

**Oefen-instellingen sheet** (practice settings; slides up, 420 px):
- hands (L / R / Beide, with hand icons);
- tempo slider 25–150% in 5% steps, with chips 50 / 75 / 100;
- view: Notenregen / Notenbalk (staff) / Beide;
- aids: note names (Geen / Letters / Nederlands / Do-re-mi), finger numbers, hint delay;
- metronome + count-in (0 / 1 / 2 bars);
- "Speel andere hand mee" (app plays the other hand) + its volume;
- strictness (Soepel / Normaal / Streng).

Settings persist per profile and per song.

**Speler (player):** see §4.3. **Resultaat (results):** see §4.10.

**Voortgang (progress):**
- 12-week calendar heatmap of practice minutes;
- weekly streak and freezes;
- total minutes, songs learned and crowns;
- badge wall (earned badges in colour, locked ones as grey silhouettes with a hint text);
- XP level bar.

**Instellingen → Verbinden** (settings → connect). Three cards:
- **MIDI:** status dot, device name, a live mini keyboard that lights up on key presses, and the sustain-pedal state.
- **Microfoon:** level meter, a "gehoorde noten" (heard notes) strip, [Kalibreren] (calibrate), and a "Koptelefoon" (headphones) toggle.
- **Scherm:** keyboard size.

Below the cards: "Vertraging" (latency) with a [Speel mee op de klik] (play along with the click) test and a ±200 ms slider.

**Instellingen → Over** (about): licences and credits, and device info (viewport, DPR, browser, `outputLatency`) for the checklist in Appendix B.

---

## 3. Feature list

### 3.1 MUST (v1), with acceptance criteria
- **M1 Installable, landscape, offline PWA.**
  - Installable in Chrome (beforeinstallprompt) and Samsung Internet ("+" icon).
  - Launched from the home screen it runs fullscreen or standalone with landscape lock.
  - Screen wake lock holds for 10 minutes with no touch.
  - In airplane mode, a cached song can be opened and played, and progress is saved and synced later.
  - In portrait, the player shows a "Draai je tablet" (rotate your tablet) overlay.
- **M2 Profiles and accounts.**
  - Up to 5 profiles. Anonymous Firebase sign-in on first start; no sign-up form.
  - "Koppel Google-account" (link Google account) keeps the same uid and data (`linkWithPopup`, with redirect fallback).
  - After linking, data appears on a second device within 10 s.
  - Each profile has its own progress, streak, XP and settings; songs are shared within the household.
- **M3 MIDI import (.mid/.midi, SMF format 0 and 1).**
  - Parsing runs in a worker with a 3 s timeout and a fallback parser.
  - Percussion (channel 10) and empty tracks are dropped.
  - A hand guess is shown and can be corrected per track or by the split line.
  - Velocity-0 note-ons are treated as note-offs; tempo changes are honoured.
  - A 5k-note file imports and is analysed in ≤1.5 s on the Tab (target, **UNVERIFIED**).
  - Test corpus of ≥20 files: MuseScore exports, performed MIDI, format 0, tempo changes, running status.
- **M4 MusicXML import (.musicxml/.xml/.mxl).**
  - Staff 1 maps to the right hand and staff 2 to the left.
  - Fingering is kept; ties are merged; simple repeats are unrolled.
  - Grace notes are dropped in v1.
  - All MuseScore 4 test exports in the corpus import with the correct note count (±1%).
- **M5 Built-in public-domain library.** At least 12 songs with all 3 levels, including Dutch children's songs (§5.12). Every file's source and licence is recorded in `songs/LICENSES.md`.
- **M6 Automatic analysis.**
  - Sections (§5.8), difficulty 1–10 (§5.9), and 3 levels (§5.10) for every song.
  - Re-analysis is triggered by `analysisVersion`.
  - The user can rename sections and move section boundaries per bar (the full editor is SHOULD S7).
- **M7 Player: Notenregen + keyboard.**
  - Hand colours, note names, finger numbers, bar lines and the now-line.
  - Keyboard auto-fits the song's range (white keys ≥36 px).
  - ≥60 fps (p95 frame ≤16.7 ms) on a 2,000-note song; target 90 fps on 90 Hz panels.
  - A pressed key lights up on the next animation frame after the input event.
- **M8 Notenbalk and Beide views.**
  - A grand-staff strip scrolls right-to-left toward a fixed playhead at 25% of the width.
  - A toggle switches between Notenregen / Notenbalk / Beide during play.
  - Available for MusicXML and for quantised MIDI; other files show a "ritme rechttrekken" (straighten rhythm) hint.
- **M9 Modes.**
  - **Luisteren** (the app plays and lights up keys and notes).
  - **Leren** (wait mode; §4.8).
  - **Meespelen** (timed, scored).
  - **Optreden** (a preset: 100% tempo, no hints, no loop, whole song).
  - Leren never advances until every expected note of the chord is satisfied.
  - Meespelen never pauses.
- **M10 Practice tools.**
  - Hands L / R / Beide, with the app optionally playing the other hand (volume 0–100%).
  - Tempo 25–150% with no pitch change (samples are rescheduled, not stretched).
  - A-B loop by dragging two handles on the mini-map, snapping to bars.
  - Metronome; count-in of 0–2 bars.
  - Drag on the highway while paused to scrub.
  - All controls are reachable in ≤2 taps from the player.
- **M11 Input.**
  - (a) **USB-MIDI via Web MIDI:** hot-plug detected within ≤2 s; CC64 sustain is handled; a 5 s timeout on `requestMIDIAccess` falls back with a message.
  - (b) **Touch keyboard:** 10-point multi-touch and glissando; sound on `pointerdown`.
  - (c) **Microphone verification** with a calibration wizard (§6.5). Targets, to be confirmed on device (**UNVERIFIED**): single notes C3–C6 at mezzo-forte in a quiet room on a piano within ±20 cents of A440 reach ≥95% recall with ≤2% false "wrong"; triads in C3–C6 reach ≥85% recall.
  - (d) A "Doorgaan" (continue) escape appears after 2 failed mic attempts at the same chord in Leren mode.
- **M12 Scoring and results.**
  - Weighted accuracy and stars at 50/75/90% (§6.6).
  - Counts for Perfect / Goed / Te vroeg (early) / Te laat (late) / Gemist (missed) / Fout (wrong), plus longest combo.
  - Timing bar and a per-bar heatmap.
  - [Opnieuw] (again), [Oefen lastige stukjes] (practise weak spots; loops the worst bars), [Volgende stap] (next step).
  - The best result per step is saved and shown on the song card and the path.
- **M13 Learning path per song and level.** Step stars, mastery %, the recommended next step, and crowns. Nothing is hard-locked.
- **M14 Gamification (basic).**
  - Weekly streak: start with 2 freezes, +1 per 5 consecutive weeks, maximum 5.
  - Daily goal ring (5/10/15/20/30 min, default 10).
  - XP and levels; 12 badges; celebration shown once per badge.
  - All rules are in §4.11.
- **M15 Localisation.** Dutch by default, with English switchable at any time with no restart. Every string is translated; no hard-coded text.
- **M16 Library.**
  - Cover-art cards; filters Alle / Bezig (in progress) / Geleerd (learned) / Favorieten / Ingebouwd (built-in); search by title or artist.
  - Library songs are never locked. If a song is above the user's level, a soft hint suggests the Makkelijk level.
- **M17 Accessibility.**
  - Colour-blind palette, with non-colour cues on every feedback state.
  - prefers-reduced-motion support plus an in-app toggle.
  - Touch targets ≥48 px; body text ≥18 px.
  - Every feedback state is distinguishable in a deuteranopia simulator.
- **M18 Privacy and legal.**
  - Songs are private to the account (Firestore rules); there are no share links.
  - Import screen shows the rights note; the About screen shows terms and a takedown contact.
  - Licences page credits all fonts, samples and libraries.
- **M19 Data safety.**
  - Local-first: Dexie/IndexedDB plus sync.
  - After the first import, the app nudges the user to link Google ("anonieme gegevens gaan verloren als je app-gegevens wist", anonymous data is lost if you clear app data).
  - "Exporteer bibliotheek" (export library) produces a .zip of the original files plus JSON.

### 3.2 SHOULD
- **S1 Volg-mij** (follow-me) mode: the accompaniment and the other hand advance only as the user plays, at the user's tempo (PianoBooster-style [pianobooster]).
- **S2** Slimme coach and automatic tempo ramp: +5–10% per clean loop pass (cf. Practice Bird).
- **S3** Dagelijkse workout: the 3 weakest sections from the last 14 days at 90% of the last successful tempo, plus a 1-minute flash-card game naming notes taken from those songs.
- **S4** Record a song on a MIDI keyboard or the touch keyboard, with count-in, quantise and hand split; export to .mid.
- **S5** Full sheet-music page with `opensheetmusicdisplay@^3.0.0` (lazy-loaded, about 1.5 MB). The OSMD cursor is driven by Klavio's own clock, and noteheads are coloured live.
- **S6** Bluetooth MIDI: a pairing guide, plus a Web Bluetooth BLE-MIDI "beta" connector.
- **S7** Editors:
  - section editor (split, merge, rename to Intro / Couplet / Refrein / Brug);
  - hand-correction editor (tap a note or drag a box to flip its hand);
  - finger-number editor.
- **S8** Android share target: share .mid/.mxl from Files, Gmail, Drive or MuseScore into Klavio.
- **S9** "Leestrainer" (reading trainer): falling notes fade or shorten as section mastery rises, and "Beide" becomes the default.
- **S10** Dynamics: with MIDI, show velocity as block brightness and a per-bar loudness lane.
- **S11** Better piano: `smplr` SplendidGrandPiano (5 velocity layers, public domain), self-hosted and loaded progressively.
- **S12** "Bekijk je spel terug" (watch your playback): replay the attempt as falling notes with errors marked.
- **S13** Startcursus (starter course), 6 micro-lessons:
  1. Vind de C (find the C)
  2. Vijf vingers rechts (five fingers right)
  3. Vijf vingers links (five fingers left)
  4. Ritme tellen (counting rhythm)
  5. Beide handen (both hands)
  6. Notenregen & notenbalk lezen (reading falling notes and the staff)
- **S14** Kids theme: bigger labels by default, sticker rewards, parent gate.
- **S15** Per-track accompaniment mixer for files with more than 2 tracks.
- **S16** Pedal lane: CC64 from the file shown as a lane on the highway's left edge.

### 3.3 COULD
- **C1** Audio-to-notes import with `@spotify/basic-pitch` (experimental; solo-piano recordings only).
- **C2** "Melodie typen" (type a melody) via `abcjs` + step entry on the keyboard; accepts note names in "C D E" or "do re mi".
- **C3** Neural mic engine (port JIT-MPE to ONNX Runtime Web) [jit-mpe].
- **C4** Opt-in, aggregated calibration defaults per device model (idea from [patent-crowd]).
- **C5** Per-finger colour scheme (Yousician-style) [yousician-notation].
- **C6** "Ghost hands" finger overlay.
- **C7** Send the other hand and the metronome to the digital piano via MIDI out.
- **C8** PDF/photo OMR via a Cloud Run service running `homr` (needs the Blaze plan; AGPL with exception, and the weights are CC BY-SA) [homr].
- **C9** Automatic A/B labelling of sections by detecting repeats.
- **C10** Lead-sheet and chord-symbol mode.

### 3.4 WON'T in v1
- public sharing or a community catalogue;
- in-app OMR or server-side transcription;
- paywall or subscriptions;
- camera-based AR;
- iOS-specific work (iOS has no Web MIDI [mdn-bcd]; the mic and touch fallbacks still work there).

---

## 4. Visual design direction

### 4.1 Art direction
- **Two modes.**
  - Browse screens (Home, library, song, results card) use a **warm, light "paper" chrome**: flat, rounded and friendly.
  - The **player is a dark "stage"**, so the glowing notes are the hero.
- **Concept, already in `src/render/theme.ts`:** "a grand piano at night". Ebony lacquer background, ivory keys, the **burgundy felt key-slip** as the line where notes land, and **brass** accents for rewards. Visualisers in the Rousseau / PianoVision style prove how engaging glowing blocks on a dark ground are [pianovision]. The exact look of those visualisers is **UNVERIFIED**.
- **No mascot.** Simply manages without one [sp-illustration]. Spend the effort on note and key effects instead.

### 4.2 Design tokens

| Token | Value | Use |
|---|---|---|
| stage.bg | gradient `#08070C` → `#17131F` | player background |
| lane / laneC | white 3.5% / 9% | vertical guides at F / C |
| barLine / beatLine | white 12% / 4.5% | horizontal grid |
| nowLine | `#FFE9B8`, 3 px, 70% plus glow | hit line |
| felt / feltHighlight | `#7A1F2B` / `#A83244` | 6 px key-slip strip |
| key.white / shade | `#F7F2E7` / `#D9D1C0` | ivory keys |
| key.black / top | `#121016` / `#2B2733` | ebony keys |
| **hand.left** | **`#3D8BFF`** (deep `#1D5FCC`) | left-hand notes and keys |
| **hand.right** | **`#2ED47A`** (deep `#14985A`) | right-hand notes and keys |
| hint | `#FFC53D` gold | hint pulse, hinted notes |
| wrong | `#FF4D4F` | wrong-key flash |
| missed | `#6B7280` at 45% | missed blocks |
| heard | white 38% | key the mic or MIDI registered |
| colour-blind hands | L `#0072B2`, R `#E69F00` (Okabe-Ito) | setting [colorblind-okabe] |
| chrome.paper / surface | `#F6F2EA` / `#FBF8F1` | browse screens |
| chrome.ink / inkSoft | `#1A1720` / `#6C6577` | text |
| primary | `#7A1F2B` (felt) with white text | main buttons on light chrome |
| reward.brass | `#D9A441` | stars, crowns, XP |
| heatmap | teal `#2DD4BF` ≥90% · amber `#F59E0B` 60–90% · red `#EF4444` <60% · grey: no notes | results |

- **Why left blue / right green:** this is the Synthesia and YouTube-tutorial convention beginners already know [synthesia-home][synthesia-labels]. Because right-hand notes are green, **"correct" is never signalled with green**; it is shown with light (brightness, glow, sparks).
- **Typography:**
  - **Lexend** (variable) for the UI; **Noto Music** for music glyphs (both OFL, already bundled).
  - Sizes: Display 40/48 bold; H1 32; H2 24; body 18 (minimum, for viewing at 60–80 cm); caption 14; note-block labels 13–15 bold; combo 28 bold; count-in numerals 96.
- **Spacing:** 4 / 8 / 12 / 16 / 24 / 32 / 48. **Radii:** cards 20, buttons 14, chips 999, note blocks 6.
- **Touch targets:** ≥48 px; primary player buttons 56 px.

### 4.3 Player layout at 1280×800
```
┌──────────────────────────────────────────────────────────────────────────────┐
│[<] Für Elise · Deel 2  [==|##loop##|==o=======]  [L|R|LR] [75%] [view] [Aa] [||]│ 56  HUD
├──────────────────────────────────────────────────────────────────────────────┤
│ Notenbalk strip (only in "Beide"/"Notenbalk"), 160 px: grand staff,            │
│ notes scroll right→left to a fixed playhead at 25% width; current bar tinted  │
├──────────────────────────────────────────────────────────────────────────────┤
│  :     ▓▓    :        :   ▓▓   :          :            combo ×24  (top-right) │
│  :     ▓▓    :   ▓▓   :   ▓▓   :     Notenregen highway (fills remaining)     │
│  :           :   ▓▓   :        :     lanes at C (9%) and F (3.5%), bar lines  │
│══════════════════════ now-line on burgundy felt ═════════════════════════════│ y≈610
│ ▌▐ ▌▐ ▌ ▌▐ ▌▐ ▌▐ ▌  ... keyboard auto-fit to song range, 184 px tall          │ 616–800
└──────────────────────────────────────────────────────────────────────────────┘
```
- **View modes:**
  - **Notenregen:** HUD 56 / highway 554 / felt 6 / keyboard 184.
  - **Beide:** HUD 56 / staff 160 / highway 394 / felt 6 / keyboard 184.
  - **Notenbalk:** HUD 56 / a large staff (2 systems visible, about 300 px) / keyboard 184. No highway; keys still light up. An optional Skoove-style "page" sub-mode sits next to continuous scroll [skoove-review].
  - **Touch keyboard mode:** keyboard height 300 px; white keys ≥48 px, so at most about 26 white keys (about 3.7 octaves); the highway shrinks to fit.
- **Falling speed** = highway height ÷ look-ahead. The default look-ahead is 3 s of real time at the current tempo, clamped so that 1–4 bars are visible. Pinch on the highway adjusts it between 2 and 5 s.
- **Keyboard auto-fit:**
  - Show the song's lowest to highest note plus 2 semitones of padding, rounded out to C or F.
  - If white keys would be under 36 px wide (Notenregen) or under 48 px (touch mode), use a **4-octave window that pans** to follow upcoming notes with a 600 ms ease.
  - Black keys are 60% of the white-key width and 62% of its height [samsung-tab context; layout grid from the visual-design research].
- The canvas backing store is scaled by devicePixelRatio. All rendering is in one `<canvas>` driven by `requestAnimationFrame`.

### 4.4 Keyboard rendering
- **Idle:** ivory white keys with a 2 px bottom shade; ebony black keys with a 3 px top highlight.
- **Markers:** a 6 px middle-C dot. Labels C3, C4, C5 at the bottom of C keys when "toetslabels" (key labels) is on.
- **Target key** (a note is arriving or being waited for):
  - fill at 100% of the hand colour;
  - 6–10 px outer glow;
  - **finger badge**: a 22 px white circle with a 14 px bold digit near the front edge of the key.
- **Preview:** the next 1–2 upcoming keys at 30% of their hand colour, as with lighted keys in Synthesia [synthesia-home] and the glowing target keys of Simply XR [sp-xr-calcalist].
- **Pressed by user:**
  - correct: the key fills with the hand colour, with an inner shadow;
  - no expectation: the key fills with "heard" white at 38%.
- **Auto-played** (other hand or Listen mode): the key fills to 50% of the hand colour, with no sparks.

### 4.5 Note blocks and labels
- **Shape:** rounded rectangle, radius 6, width = key width − 2 px.
  - Vertical gradient from 100% of the hand colour to the colour at 80% lightness, a 1 px lighter top edge, and a darker "tail" marking where to release.
  - Minimum height 14 px. **Block length = note duration** [yousician-notation].
- **Inside the impact zone** (the last 250 ms before the now-line): soft outer glow. Use **pre-rendered glow sprites**, not per-frame `shadowBlur`, for performance.
- **Labels:** the note name at the leading (bottom) edge, drawn only if the block is ≥22 px wide and ≥20 px tall. The finger number sits in an 18 px white circle beneath it.
- **Note-name systems** (setting):
  - *Geen* (none);
  - *Letters* (C D E… B);
  - *Nederlands* (C, Cis, Des… Bes; Dutch accidental names: cis/dis/fis/gis/ais and des/es/ges/as/bes);
  - *Do-re-mi* (fixed do: do re mi fa sol la si; common in Flanders, **UNVERIFIED**);
  - "Alleen op mijn hand" (only on my hand) [synthesia-labels].
- **Non-colour cue when labels are off:** a small "L"/"R" corner tag, or diagonal stripes (15% opacity) on left-hand blocks when "Patronen" (patterns) is on.
- **Other hand,** when not being practised: 35% opacity, or hidden.
- **Bar numbers:** 11 px at the left edge on each bar line.
- **Section name chip:** slides in at the top-left of the highway for 1.2 s when a new section starts.

### 4.6 Feedback states (single meaning each)

| State | Visual | Non-colour cue | Sound |
|---|---|---|---|
| Hit: Perfect | key fill on the same frame; 80 ms white core flash; block "consumed" into the key; 10–14 sparks (hand colour + white) rising for 300–500 ms; 250 ms ring ripple | sparks | the piano note itself |
| Hit: Goed | as above without the white core; 8 sparks | sparks | piano |
| Te vroeg / Te laat (accepted) | as Goed, plus a 12 px chevrons glyph above the key for 400 ms: `‹` early, `›` late | chevrons | piano |
| Hinted (Leren) | gold `#FFC53D` pulse on the key at 0.8 Hz + a soft gold beam from block to key; once played, the block or notehead gets a gold edge | pulsing ring | none |
| Wrong key | red `#FF4D4F` flash on **the pressed key only** for 150 ms; ±3 px shake of that key for 120 ms; 14 px cross glyph (U+2715) fading over 300 ms; **never shake the whole screen** [juice] | cross | the piano note (no buzzer) |
| Missed | block turns slate `#6B7280` at 45% with a dashed outline; it passes the now-line and fades over 300 ms; the combo breaks with a quiet grey "crack" | dashed outline | none |
| Heard (mic) | key at white 38% + a pill above the keyboard: "gehoord: E4" | text | none |
| Auto-played | key at 50% of the hand colour; blocks at 35% | dimmed | piano (other hand) |

Red appears only in timed modes. In **Leren**, a wrong key just flashes and does not mark the note as failed, as in Simply [sp-basics].

**Staff noteheads** (Notenbalk) are neutral ink until played. A correctly played notehead then fills with its hand colour (the same meaning as on the highway: "your hand played it right"). Hinted noteheads turn gold; wrong or missed ones turn red or grey.

### 4.7 Motion spec

| Element | Spec |
|---|---|
| Key light-up | next animation frame after the input event, before scoring is computed |
| Wait-mode stop | the highway eases to 0 over 120 ms; the now-line glow "breathes" at 0.8 Hz |
| Count-in | numerals "4 3 2 1" at 96 px, centred, 300 ms fade each; the now-line pulses on each beat; metronome clicks |
| Combo | counter at the top-right of the highway, 28 px bold. Milestones 10/25/50/100 trigger a 600 ms "×25!" pop. The now-line glow goes white → gold (25) → a slow rainbow shimmer cycling over 2 s (50+) |
| Loop restart | 300 ms "rewind": blocks fly back up; a "×3" counter chip; on a clean pass, the chip "Schoon! +5% tempo" (when the ramp is on) |
| Tempo change | the tempo badge scales 1 → 1.2 → 1 over 250 ms, with an arrow |
| Stars (results) | each star fills over 350 ms with scale 0 → 1.25 → 1; the piano plays C5, E5, G5 for stars 1–3 |
| Confetti | 1.5 s full screen, only for 3 stars, a first completion or a crown; at 1–2 stars a small sparkle burst |
| Reduced motion | no particles, shake or confetti; fades only; static badges |

Effects stay short and are reserved for important events [juice]. **Latency:** perceptible thresholds are about 49 ms (just noticeable audio latency) [jnd-latency]; musicians detect key-to-sound delays of about 102±65 ms and non-musicians about 180±104 ms [pmc-latency]. Visual feedback must therefore be immediate. The judgement (sparks, chevrons) may follow up to 1 frame later.

### 4.8 Wait-mode (Leren) visuals
1. As the next chord reaches the now-line, the highway eases to a stop (120 ms).
2. Target keys glow in their hand colour with finger badges.
3. For chords, each key gets a **check badge** when pressed. The highway resumes once all of them are satisfied.
4. **Hint escalation:**
   - after 1.5 s (configurable): a gold pulse plus a beam from the block to the key;
   - after 3 wrong attempts: the note name and finger number appear at 28 px on the key.
5. In mic mode, a live "gehoord" pill shows the detected note, so users can tell a detection problem from a playing problem. After 2 failed attempts, a **[Doorgaan]** (continue) button appears; the note is scored as hinted.

### 4.9 HUD and practice toolbar (always visible, no hidden pause menu)
Left to right:
- [<] back;
- title + section chip;
- **mini-map**: 420×28 px song timeline with sections as blocks coloured by best stars, a playhead dot, and two **loop handles** (drag; snap to bar);
- hands toggle [L | R | LR] with hand icons;
- tempo chip (tap: slider sheet with presets 50/75/100);
- view toggle;
- "Aa" aids sheet;
- metronome icon;
- pause.

While paused, dragging on the highway scrubs and two-finger pinch zooms. This goes beyond Simply's reduced Android pause menu [sp-menu].

### 4.10 Results screen
A centred card of 720×520 over the blurred player.
```
┌───────────────────────── 720 × 520 ─────────────────────────┐
│              *   *   *        (3 stars, 120 px)             │
│             Nieuw record!  (ribbon if personal best)        │
│ ┌── Accuracy donut ─┐   Timing:  vroeg |====|==op tijd==|=| laat │
│ │      92 %         │   Per maat: ▮▮▮▮▮▯▮▮▮▮▮▮▯▯▮▮  (heatmap)   │
│ └───────────────────┘   tap a red/amber bar → loop there     │
│ Perfect 61 · Goed 18 · Te vroeg 4 · Te laat 3               │
│ Gemist 5 · Fout 2 · Langste reeks 34                        │
│ +120 XP   [====== Niveau 7 ======>]                         │
│ [Opnieuw]   [Oefen lastige stukjes]   [Volgende stap >]     │
└─────────────────────────────────────────────────────────────┘
```
- **Heatmap:** one bar per measure, using the teal / amber / red / grey scale.
- **[Oefen lastige stukjes]** loops the contiguous amber and red measures ±1 bar in Leren mode at 80% tempo.
- **Timing bar:** a histogram of `offsets` (from `EngineSummary`). It makes "unhearable" timing visible [unhearable] and fills the detail gap identified in [aaai-feedback].
- **Leren results** omit the timing section and show "zonder hulp / met hint" (without help / with hint) instead.
- Layout patterns follow Yousician, Melodics and rhythm games [yousician-score][melodics-scoring][sonolus].

### 4.11 Gamification rules
- **XP per session:** `round(activeMinutes × 10) + 25 × newStars + 50 × firstStepClear + 200 × newCrown`.
  - "Active" means at least one input event in the last 20 s.
  - Level L → L+1 needs `100 + 50·(L−1)` XP. Shown as "Niveau 7" with a bar.
- **Weekly streak:**
  - A week runs Monday to Sunday (Europe/Amsterdam local time) and counts if it has ≥1 session with ≥3 active minutes.
  - Users start with 2 freezes and earn +1 per 5 consecutive weeks (maximum 5). A freeze is used automatically for a missed week [sp-streak].
  - Shown as a flame icon with the week count.
- **Daily goal ring:** default 10 min; the ring closes with a brass burst.
- **Badges** (v1, 12), each with a full-screen celebration shown once (2.5 s, tap to dismiss):
  - Eerste noten (first notes)
  - Eerste nummer toegevoegd (first song added)
  - Eerste 3 sterren (first 3 stars)
  - Beide handen (both hands)
  - Tempo 100%
  - Gemeesterd! (mastered)
  - 5 nummers geleerd (5 songs learned)
  - Weekreeks 4 / 12 / 52 (weekly streak 4 / 12 / 52)
  - 60 minuten geoefend (60 minutes practised)
  - Notenlezer (note reader; flash cards, SHOULD)
- **Tone:** tasteful for adults; the kids theme adds stickers and bigger animations.

### 4.12 Library cards and covers
- **Card** (280×220):
  - a 160 px generated cover;
  - title (20 px semibold, 1 line), artist (14 px);
  - difficulty as 1–5 small piano-key icons;
  - per-level pips (M / G / O) with best stars;
  - a 32 px mastery ring; crown; favourite heart.
- **"Song fingerprint" cover:**
  - background gradient `hsl(h,70%,55%)` → `hsl(h+40,75%,40%)`, where `h = coverHue`;
  - overlay: a white 30% mini piano-roll of the song's first 16–32 notes, so every song looks unique;
  - a large Noto Music glyph;
  - the title's initials.

### 4.13 Accessibility
- **Colour-blind mode** [colorblind-smashing][colorblind-okabe]:
  - hands become Okabe-Ito blue and orange;
  - the hint becomes a white pulsing ring with a "!" glyph (gold is too close to orange);
  - the heatmap becomes blue → orange.
- Every state has a non-colour cue (§4.6).
- Contrast: labels on fills ≥3:1 (white bold on blue; `#0B1026` on green).
- Text size setting: Normaal / Groot (×1.2), because `index.html` uses `user-scalable=no`.
- Reduced motion (§4.7).
- Browse screens use ARIA labels. The canvas player posts brief `aria-live` summaries.

---

## 5. Song import and processing

### 5.1 Sources and formats

| Source | v1? | Information quality | Library |
|---|---|---|---|
| MIDI .mid/.midi | MUST | exact pitch and timing, tempo map, CC64; **no hands, no fingering**; performed files are not quantised | `@tonejs/midi@2.0.28` (MIT; last published 2022-02-04), fallback `midi-file@1.2.4` [tonejs-midi][midi-file] |
| MusicXML .musicxml/.xml/.mxl | MUST | hands (staff 1/2), fingering, ties, bars, repeats | own DOMParser parser + `fflate` for .mxl unzip (in repo; the research named JSZip 3.10, but fflate is smaller) |
| Built-in public-domain library | MUST | hand-made, perfect | JSON bundled in the app |
| Recording via MIDI or touch | SHOULD | timed performance | Web MIDI; export with `@tonejs/midi` or `midi-writer-js@3.2.1` [midi-writer] |
| ABC / typed melody | COULD | bar grid; mostly one melody | `abcjs@6.7.3` (MIT) → `synth.getMidiFile` → MIDI pipeline [abcjs] |
| Audio (solo piano) | COULD, experimental | rough, unquantised | `@spotify/basic-pitch@1.0.1` (Apache-2.0, tfjs ^3.2; model about 0.9 MB; mono 22.05 kHz; 2 s windows) [basic-pitch-ts][basic-pitch-inference] |
| PDF / photo | WON'T (guide only) | needs OMR; nothing runs in the browser | Audiveris (AGPL desktop), homr (Python), MuseScore PDF import (**UNVERIFIED**) [audiveris][homr] |

**Not used:**
- `@magenta/music`: last published 2021; 30–60 MB checkpoints; can't run in a worker; flagged in an npm supply-chain alert [magenta].
- `webaudiofont`: GPL [webaudiofont].

### 5.2 Pipeline (all in a Web Worker; the UI shows the B2 checklist)
```
intake → sniff → parse (3 s timeout) → SongDraft → tracks/hands → clean → quantise? →
tempo/meter/key → sections → levels (easy/medium/original) → difficulty per level →
metadata/cover → finalizeSong() → Dexie (+ original file) → Firestore sync
```
Everything downstream (renderer, practice engine, staff, scoring) reads only the internal `Song` object (`src/core/types.ts`). Musical time is in **beats**; seconds come from the tempo map.

### 5.3 Intake and format sniffing
- Use `<input type="file">` with a **broad or absent `accept`** list. Android pickers often lack MIME types for .mid and .mxl and grey them out (**UNVERIFIED**; cf. Tonejs/Midi issue #196).
- **Share target** (Chrome Android 76+, Samsung Internet 12+) and drag and drop are SHOULD. `file_handlers` is not supported on Android [mdn-bcd].
- **Sniff the first bytes:**
  - `MThd` → MIDI
  - `PK` → .mxl (zip; read `META-INF/container.xml`)
  - `<` → MusicXML (check for the `score-partwise` / `score-timewise` root)
  - text starting with `X:` → ABC
  - otherwise try audio decode (COULD) or show an error
- **Limits:** 2 MB file, 20k notes, 30 minutes. Over-limit files get a friendly refusal.

### 5.4 MIDI specifics
- Parse with `@tonejs/midi`. It splits tracks by channel and program, exposes `controlChanges.sustain` (CC64), and maps ticks to seconds and measures [tonejs-midi].
- **Guard against known bugs:** `ticksToSeconds` can hang on some exports [tonejs-midi-187], and velocity-0 note-ons are not always treated as note-offs. Therefore:
  - run the parser in a worker with a 3 s timeout;
  - on timeout or exception, fall back to our own `midi-file`-based converter (raw events → absolute ticks → seconds via our own tempo-map loop).
- **Validation:**
  - drop channel-10 percussion and empty tracks;
  - drop zero-length notes;
  - merge duplicate overlapping notes of the same pitch;
  - keep both ticks and beats.
- Keep **CC64** for audio and display. In Leren mode, notes still held under the pedal are never judged as wrong.

### 5.5 MusicXML specifics
- Walk `<measure>` elements with a cursor in divisions; handle `<backup>` and `<forward>`, and `<chord/>`.
- `<staff>` sets the hand; `<voice>` is kept.
- Merge `<tie type=start|stop>`.
- Keep `<technical><fingering>`.
- Tempo comes from `<sound tempo>` (default 100 BPM if absent, shown as editable in B4).
- Take pedal from `<direction>`.
- **v1 scope:** unroll simple repeats and voltas; drop grace notes.
- **Plan B** if repeats or timing get hard: Verovio (LGPL WASM, about 7 MB) `renderToMIDI` + `renderToTimemap` [verovio].
- Test with MuseScore exports, including compressed .mxl. Piano Marvel shows MuseScore exports can be tricky [musescore-garbled].

### 5.6 Hand separation (in order of trust)
1. **MusicXML staves:** staff 1 = right hand, staff 2 = left hand.
2. **Track or channel names:** right / RH / rechts / treble / upper / "Piano 1" versus left / LH / links / bass / lower / "Piano 2".
3. **Two melodic tracks:** the one with the higher mean pitch is the right hand.
4. **A single track:** greedy, cost-based split per chord.
   - Group onsets within 40 ms (or 1/32 beat) into chords.
   - For a sorted chord of n notes, try every split k (notes `[0,k)` → L, `[k,n)` → R) and choose the lowest cost:
     ```
     cost = |meanL − centerL| + |meanR − centerR|                      // distance to each hand's running centre (EMA, α=0.3)
          + 8·max(0, spanL − 14) + 8·max(0, spanR − 14)                // span over ~an octave+ is unplayable
          + 20·max(0, countL − 5) + 20·max(0, countR − 5)
          + 30·[maxL > minR]                                           // no crossing
          + 0.5·Σ|pitch − splitPoint| for notes on the "wrong" side   // bias to the split line (default 60 = C4)
     ```
   - Then smooth: flip isolated single-note hand switches when doing so lowers the total cost.
   - Automatic splitting is guesswork [musescore-split], so the user always gets a **draggable split line**, **tap-to-flip** (SHOULD S7) and **swap hands**. Corrections are stored as `handOverrides`.

### 5.7 Cleaning and quantisation
- **Is the file quantised?** It is if ≥70% of onsets fall within ±10 ticks (or ±15 ms) of the 1/16 grid. If not, B4 offers "Ritme rechttrekken" (1/8 or 1/16), and the Notenbalk view needs it.
- **Quantise:** snap onsets to the grid when within 40% of a cell; snap durations to the nearest grid value ≥ one cell; never create overlaps of the same pitch.
- **Tempo:** if the file has no tempo or uses the MIDI default of 120 with performed timing, estimate beats with a simple inter-onset histogram. The user can confirm with tap-tempo.

### 5.8 Sections
- Candidate boundaries are bar lines.
- **Boundary score:**
  - +3 for a MusicXML rehearsal mark, double barline or repeat sign, or a MIDI marker;
  - +2 for a rest or a long note (≥2 beats) ending at the bar;
  - +1 for a melodic cadence (long note on beat 1).
- **Target length:** 4 bars, or 8 bars if a bar lasts under 2 s at 100% tempo. Minimum 2 bars, maximum 16, aiming for 8–20 s.
- Choose boundaries by dynamic programming (maximise boundary score minus a length penalty).
- Include a pickup bar (anacrusis) in section 1. Merge a final section shorter than 2 bars into the previous one.
- **Names:** from markers or rehearsal marks if present, otherwise "Deel 1…n". The user can rename them (Intro / Couplet / Refrein / Brug).
- On the timeline, sections appear as coloured blocks.

### 5.9 Difficulty estimation (1–10, computed per level)
Features are computed at 100% tempo, per hand where relevant:

| Feature | Normalisation (piecewise linear 0 → 1) | Weight |
|---|---|---|
| Peak note-event density: p90 over 4-bar windows (events/s; a chord = 1 event) | 0.5 → 0, 6 → 1 | 0.30 |
| Hand independence: share of onsets in one hand while the other is active with a different rhythm | 0 → 0, 0.6 → 1 | 0.15 |
| Chord size: p90 notes per hand-chord | 1 → 0, 4 → 1 | 0.12 |
| Rhythmic complexity: share of onsets off the 1/8 grid + tuplets + syncopation | 0 → 0, 0.4 → 1 | 0.12 |
| Melodic leaps: mean absolute interval per hand (semitones) | 2 → 0, 9 → 1 | 0.10 |
| Hand span: p90 chord span (semitones) | 4 → 0, 12 → 1 | 0.08 |
| Range / position shifts: total range ÷ 12 | 1 → 0, 4 → 1 | 0.08 |
| Black-key share | 0 → 0, 0.5 → 1 | 0.05 |

- `difficulty = round(1 + 9 · Σ wᵢ·normᵢ)`, clamped to 1–10, shown as 1–5 key icons (`ceil(d/2)`).
- **Calibration anchors** from the built-in library: Kortjakje RH ≈ 1; Ode an die Freude Gemiddeld ≈ 3; Minuet in G Origineel ≈ 4–5; Für Elise (A section) Origineel ≈ 5–6.
- **Recommended start tempo:** `min(100%, targetEventsPerSec(profileLevel) ÷ peakDensity)`, with targets 1.5 / 2.5 / 4 events/s for the three onboarding levels.

### 5.10 Simplification levels (deterministic; recomputed on device; cached)
- **Makkelijk (easy):**
  1. Use the right-hand notes; if there are none, use the skyline of all notes.
  2. **Skyline:** per onset group (within 1/16 beat or 40 ms), keep the highest pitch.
  3. Drop grace notes (shorter than 1/16 beat and followed within 1/16 beat by another note) and ornament clusters (≥4 alternating notes between 2 pitches within 1 beat → keep the first).
  4. Quantise onsets to 1/8. Round durations to {½, 1, 1½, 2, 3, 4} beats; extend to the next onset if the gap is under ¼ beat.
  5. Fold the melody by octaves into a 1.5-octave window centred so the median is about E4–G4 (MIDI 64–67).
  6. Optional "C-positie" (C position) toggle: transpose by −6…+5 semitones to C major or A minor (off by default, so the song matches the original recording).
  7. The removed notes and the left hand can be played by the app as soft accompaniment ("Begeleiding", on by default).
- **Gemiddeld (medium):**
  - **Right hand:** skyline melody (quantised to 1/16, dotted rhythms kept). Keep a second voice only if it is within an octave and falls on a strong beat (at most 2 notes).
  - **Left hand:** harmony reduction per half-bar (or per bar above 120 BPM).
    - Bass = the lowest left-hand note in the segment. If there is none, the root is found by matching the segment's duration-weighted pitch-class set (bass weighted ×1.5) against major, minor, diminished, sus4 and dominant-7 templates (best cosine).
    - Output one left-hand note per segment, held for its length. Use an open fifth (root + 7) if the segment is ≥2 beats.
    - Keep the left hand in C2–C4 (MIDI 36–60), choosing the octave closest to the previous left-hand note. Re-strike at least once per bar.
- **Origineel (original):** every note after cleaning (§5.4 and §5.7); chords capped at 10 notes.
- Each level stores its own difficulty, best stars and crown.

### 5.11 Metadata
- **Title:** MusicXML `work-title` / `movement-title`, else the MIDI track-0 name, else the filename (with "_" and "-" cleaned up).
- **Artist:** MusicXML `creator`, else blank.
- **Key:** from the file, else Krumhansl-style key-finding on the pitch-class histogram (background knowledge).
- **Cover hue:** a hash of the title.

### 5.12 Built-in library (our own arrangements of public-domain works; EU rule: author died more than 70 years ago)
- **Dutch / traditional:** Altijd is Kortjakje ziek (Twinkle Twinkle), Vader Jacob, In de maneschijn, Sinterklaas kapoentje.
- **Classical:**
  - Ode an die Freude and Für Elise (Beethoven, d. 1827)
  - Minuet in G, BWV Anh. 114 (attributed to Petzold)
  - Prelude in C, BWV 846 (Bach)
  - Canon in D (Pachelbel)
  - Gymnopédie No. 1 (Satie, d. 1925)
  - Wiegenlied (Brahms)
  - The Entertainer (Joplin, d. 1917)
- **Folk / other:** Greensleeves, Scarborough Fair (traditional), Jingle Bells (Pierpont).
- **Happy Birthday:** the songwriters were Mildred Hill (d. 1916) and Patty Hill (d. 1946), which suggests EU public domain from 2017. **UNVERIFIED**; needs a legal check.
- Every arrangement is made from the public-domain original, never copied from a modern edition. Source and licence are recorded per file.

### 5.13 Legal notes (not legal advice)
- Transcriptions of copyrighted songs are still covered by copyright.
- The Dutch private-copy exception (Auteurswet art. 16c) and CJEU rulings (ACI Adam C-435/12; Austro-Mechana C-433/20, private copies in the cloud) support private, personal use. This is background knowledge and **UNVERIFIED**.
- Therefore:
  - uploads are private per account;
  - no sharing or catalogue;
  - terms of use plus a takedown contact;
  - have a lawyer review before any sharing feature.
- **"Zo vind je nummers"** (where to find songs) help panel:
  - MuseScore.com: free accounts can download public-domain and original works, up to 20 a day; the rules are changing, so **UNVERIFIED** [musescore-dl];
  - free MuseScore Studio → *Exporteren als MusicXML (.mxl)* or MIDI;
  - for audio, PDF or YouTube sources: external converters (Piano2Notes, Klangio, Songscription, MuseScore PDF import), then import the result.
- No scraping or link-importing from those sites.

---

## 6. Input, note verification and timing

### 6.1 One input model
- Every source emits `InputNoteEvent {type:'on'|'off', midi, velocity 0–1, timeMs (performance.now clock), source:'midi'|'mic'|'touch'|'keyboard'}` through `InputHub` (`src/core/contracts.ts`).
- The practice engine never knows which device produced an event, except for:
  - **timing windows** (§6.6), which depend on the device;
  - **echo policy:** with MIDI input, the digital piano already makes the sound, so the app **does not** play the user's own notes by default. A setting "Speel mijn noten ook in de app" (also play my notes in the app) exists for silent controllers. With touch input, the app always plays them.

### 6.2 USB-MIDI (primary input)
- Galaxy Tabs act as USB host. Use a class-compliant keyboard via USB-C OTG, with a 5-pin MIDI-to-USB adapter for older pianos [sp-usb-android].
- The setup page illustrates the cables: USB-B → USB-C, or USB-C ↔ USB-C.
- **Calling Web MIDI:**
  - Call `navigator.requestMIDIAccess({sysex:false})` **only from a "Verbind keyboard" (connect keyboard) tap**. Since Chrome 124 the whole API is behind a permission prompt [chrome-midi-perm]. It needs HTTPS, which Firebase Hosting provides, and `Permissions-Policy: midi=(self)`, which is already in `firebase.json`.
  - Wrap the call in a **5 s timeout**. There is one report of Samsung Internet 19 on a tablet never resolving it [samsung-midi-hang]. On timeout show: "MIDI werkt het best in Chrome" (MIDI works best in Chrome), with mic and touch as fallbacks.
  - Watch `onstatechange` for hot-plug, then show the toast "Keyboard verbonden: <naam>" (keyboard connected).
  - Handle note-off and note-on with velocity 0. Handle CC64 sustain. Use `event.timeStamp`, which is on the performance.now clock [mdn-outputts].
- **Support:** Chrome Android 43+ and Samsung Internet 4.0+ per MDN data. Firefox Android and iOS have none [mdn-bcd][caniuse-midi]. The W3C spec is still a Working Draft [w3c-webmidi].

### 6.3 Bluetooth MIDI (SHOULD, "beta")
- Chrome on Android only exposes BLE-MIDI devices that **another app has already paired** [chromium-ble].
- Step 1: a guide: pair the piano via a BLE-MIDI connect app or Android settings, then reopen Klavio.
- Step 2: a "Verbind Bluetooth-piano" (connect Bluetooth piano) button using Web Bluetooth (`requestDevice` with the standard BLE-MIDI GATT service). It parses BLE-MIDI packets (timestamp header bytes and running status) into the same InputHub [adafruit-ble].
  - Add `bluetooth=(self)` to the Permissions-Policy.
  - Samsung Internet support for Web Bluetooth is **UNVERIFIED**.

### 6.4 Touch keyboard
- Pointer Events with `touch-action:none`. Each `pointerId` tracks one key, so 10 touches can be active at once.
- Sliding a finger to a neighbouring key sends note-off and note-on (glissando).
- Sound and visual on `pointerdown`, never on `click`.
- Fixed velocity 0.75 with a "soft" curve.
- White keys ≥48 px (§4.3).
- Touch-panel latency is **UNVERIFIED**; cover it in the tap calibration (§6.7).

### 6.5 Microphone verification algorithm (score-informed; v1 engine)
**Principle:** because we know which notes are expected, the question becomes "did expected note X just start?", not open-ended transcription. This is the same structure as MusicSense: per-key evidence feeding an expected-note matcher [joytunes-musicsense]. It follows score-informed transcription and tutoring research [ismir-score-informed][benetos-tutor]. Single-pitch trackers (McLeod via `pitchy`, YIN) are helpers only, because piano notes ring on and overlap [pitchy].

**Capture.**
- `getUserMedia({audio:{echoCancellation:false, noiseSuppression:false, autoGainControl:false, channelCount:1}})` with plain (non-`exact`) values, because `exact` can throw. Voice processing damages sustained tones; in Chrome, `echoCancellation:false` turns off all processing [moz-aec][webrtc-agc].
- Read `track.getSettings()` and log the result per device.
- An AudioWorklet only copies samples into a ring buffer, keeping each 128-frame block well under the ~3 ms budget [moz-worklet][worklet-pattern].
- It posts 512-sample chunks over a **MessageChannel port sent directly to the analysis Worker**, so the main thread isn't involved.
- No SharedArrayBuffer and no COOP/COEP headers in v1, because they may break Auth popups (background knowledge).

**Per hop** (512 samples at 48 kHz ≈ 10.7 ms), in the Worker:
```
X4  = |FFT(hann(last 4096))|   // ≈85 ms, used for p ≥ 48 (C3) and for onset timing of all p
X8  = |FFT(hann(last 8192))|   // ≈171 ms, pitch confirmation for p < 48
candidates = expected ∪ expected±1 ∪ expected±2 ∪ expected±12   (≈ ≤25 pitches)
for p in candidates:
  f0 = 440·2^((p−69)/12)·2^(tuningCents/1200)
  f_n = n·f0·sqrt(1 + B(p)·n²)              // stretched partials (inharmonicity)
  S(p) = Σ_{n=1..8} w_n · peak(X, f_n, ±30 cents + ½ bin)   // parabolic interpolation
         w_n = n^-0.5 ; if p < 48: w_1 = 0.3 (weak fundamental), w_2..w_6 = 1.0
  L(p,t) = 20·log10(S+ε) − noiseFloor(p) − selfMask(p,t)
  flux(p,t) = L(p,t) − min(L(p,t−1..t−4))     // rise over ~40 ms
  ONSET(p) ⇐ flux(p,t) > θ_on (6 dB; sensitivity slider maps 4..10 dB)
           ∧ flux(p,t) ≥ flux(p,t±1)          // local peak
           ∧ L(p,t) > 12 dB
           ∧ octaveOK(p)
octaveOK(p):
  odd  = mean(H1,H3,H5 of p);  even = mean(H2,H4,H6 of p)
  if odd < even − 9 dB: reject          // user probably played p+12 (its partials = p's EVEN partials)
  sub  = mean(H at 0.5·f0, 1.5·f0, 2.5·f0)
  if sub > odd − 3 dB: reject           // user probably played p−12 (it adds energy between p's partials)
emit {midi:p, timeMs: tLastSample − 0.5·window4096 − inputOffsetMs, confidence: flux}
```
- **Inharmonicity default B(p):** 1e-4 for MIDI 40–70, rising (log-interpolated) to about 1e-3 at MIDI 28 and about 1e-2 at MIDI 100. With B = 1e-3 the 10th partial is about +83 cents sharp [inharmonicity].
- **Correction to the research note:** checking p's *odd* partials only rejects the **p+12** confusion. Playing p−12 also produces all of p's partials, so the **sub-partial check** is also required.
- **Attacks, not presence:** a note counts only on a new onset. Ringing, sustain pedal or held notes never count again, and repeated notes need a new attack. Piano multi-band energy-weighted flux with adaptive thresholds reaches F = 97.07 versus 95.43 for a fixed threshold [onset-piano].
- **Chords:**
  - Leren: a chord is satisfied when every note has an onset after the chord became current (or ≤150 ms before), all within a 400 ms spread. In Soepel mode, n−1 of n notes is enough for n ≥ 3.
  - Meespelen: each note is judged on its own.
- **Wrong notes (mic mode only, conservative):** a non-expected candidate counts as "Fout" only if its L is ≥6 dB above the nearest expected candidate and no expected onset falls within ±150 ms. Wrong notes don't break the combo in mic mode.
- **Self-masking** (the app's own sound leaking into the mic):
  - For each note q the app plays, raise the threshold on q, q±12 and q+19 by `leakDb(q) × max(0, 1 − Δt/1.2 s)`. `leakDb` is measured in calibration, default 12 dB.
  - The "Koptelefoon" (headphones) toggle sets it to 0.
  - We do not rely on echo cancellation. Whether Android Chrome's AEC removes Web Audio output is **UNVERIFIED** [chrome-aec], and it damages music anyway.
  - Default in mic mode: the other hand is played at 50% volume, and "first listen, then you play" prompts are used.
- **Tuning tracker:** `tuningCents ← 0.95·c + 0.05·measured` on clean single notes, using `pitchy` with clarity > 0.9.
- **Cost:** two FFTs (4096 and 8192) per hop plus about 25×8 peak lookups is small for a tablet CPU. FFT via `fft.js` (MIT; version **UNVERIFIED**) or our own radix-2.
- **Expected feedback delay:** about 80–150 ms. This is a calculation and **UNVERIFIED**. Scores use the onset timestamps, so the delay only affects how quickly visual feedback appears.
- **Targets:** see M11. Unit-test against recorded WAV files covering C2–C7, triads, pedal, repeated notes and leakage before testing on the device.
- **Upgrade path (COULD C3):** JIT-MPE, a causal model with 86k parameters that outputs 88 keys per 10 ms with 20 ms frames, about 2.4 ms per frame on one CPU thread, MIT [jit-mpe]. Its output would replace S(p); our onset detection and matcher stay. A browser port is **UNVERIFIED**.
- **Basic Pitch** is for offline import only. Its 2 s windows would add about 1–2 s of delay [basic-pitch-inference].

### 6.6 Practice engine: matching, judging and scores
**Timing windows in real time** (independent of tempo; defaults match `DEFAULT_PRACTICE_OPTIONS` 90/180):

| | MIDI / touch | Mic |
|---|---|---|
| Perfect | ±90 ms | ±120 ms |
| Goed | ±180 ms | ±220 ms |
| Te vroeg / te laat (accepted) | ±280 ms | ±320 ms |

Strictness multiplies these windows: **Soepel ×1.3 / Normaal ×1.0 / Streng ×0.6**. Streng with MIDI gives Perfect at about ±54 ms, which answers Simply's loose-timing criticism [knowyourinstrument].

**Meespelen matching:**
- For each note-on at corrected time t: among pending notes of the judged hand(s) with the same pitch and |Δ| ≤ accepted window, take the closest and judge it.
- If there is none:
  - ignore it if the same pitch is currently being auto-played (the user is doubling);
  - otherwise count it as **Fout** (wrong).
- Each frame, pending notes with `now − t_n > accepted` become **Gemist** (missed).

**Leren:** the expected set is the chord cluster at the now-line (§4.8). The scoring credit depends on first-try or hint status (below).

**Credits per note:**
- Perfect 1.0 · Goed 0.85 · Te vroeg/laat 0.6 · Gemist 0
- Leren only: correct on the first try 1.0 · after a wrong attempt 0.7 · after a hint 0.5

**Wrong-note penalty:** 0.25 each, capped at 20% of the note total.

**Accuracy and stars:**
- `accuracy = max(0, Σcredit − penalty) / notesTotal`
- **Stars:** ≥0.50 = 1, ≥0.75 = 2, ≥0.90 = 3 (Melodics' documented thresholds [melodics-scoring]; tunable).
- An evenly early or late player lands at about 60%, i.e. 1 star. This is intentional.
- **Points** (only used for "Nieuw record!"): 100 / 85 / 60 / 50 per credit class, multiplied by a combo factor of 1.0 + 0.1 per 10 combo (maximum 1.5). Stars depend only on accuracy, so they stay honest.

### 6.7 Clocks, latency and calibration
- **One timeline.**
  - Audio is scheduled on `AudioContext.currentTime` with lookahead, never with `setTimeout`.
  - Each frame, read `ctx.getOutputTimestamp()` to get `{contextTime, performanceTime}` [mdn-outputts]:
    - **visual song time** = `contextTime + (now − performanceTime)/1000`, i.e. what is *audible* now;
    - **input event** (performance.now clock) → audible context time with the same mapping, minus the calibrated `latencyMs`.
  - The visuals then line up with the sound even when `outputLatency` is large.
- **Android latency facts:**
  - The CDD recommends ≤45 ms continuous output and ≤20 ms round-trip [android-cdd].
  - Google measured an average round-trip of about 39 ms on popular phones in 2021, versus 109 ms for Samsung devices in 2017 [android-latency-blog].
  - There is no runtime API for total path latency [android-latency-ndk].
  - `AudioContext.outputLatency` is an estimate [webdev-outputlatency].
  - Chrome's adaptive buffering on Android adds latency [chrome-adaptive-buffer].
  - Bluetooth audio adds the most.
  - Real values on the Tab are **UNVERIFIED**.
- **Calibration wizard** (Instellingen → Verbinden), saved per device + input type + output route (speaker / wired / Bluetooth):
  1. **Stilte** (silence, 2 s): noise floor per candidate band (mic).
  2. **Speel C4 drie keer** (play C4 three times), then A4: tuning offset in cents and loudness; adjusts θ_floor (mic).
  3. **Lektest** (leak test): the app plays C5+E5+G5 at practice volume through the speaker and measures leakDb. Above 20 dB, recommend wired headphones or lower volume (mic).
  4. **Speel mee op de klik** (play along with the click): 8 clicks at 90 BPM; the user plays any key. `median(onset − click)` becomes `latencyMs` for MIDI, touch or mic. A manual ±200 ms slider with a live test remains available.
  5. Ask "Gebruik je een Bluetooth-koptelefoon?" (are you using Bluetooth headphones?) and warn about the delay. Also treat `outputLatency` > 100 ms as a Bluetooth hint (**UNVERIFIED**).
- Calibration lives in a **per-device record**, not in the synced profile.

### 6.8 Audio output
- `new AudioContext({latencyHint:'interactive'})`, created once and resumed on the first tap.
- **Current piano:** the repo's 30-sample set (A / C / D♯ / F♯ per octave, about 2.0 MB MP3), pitch-shifted by up to ±1.5 semitones, with velocity mapped through a gain + low-pass curve, CC64 sustain and release envelopes.
  - The filenames match the Tonejs/audio **Salamander** set (CC-BY 3.0, Alexander Holm) [salamander]. Confirm the provenance and credit it.
- **SHOULD:** `smplr@^1.3.0` SplendidGrandPiano (public-domain Steinway samples; 5 velocity layers, 303 samples) [smplr][splendid].
  - **Self-host** the samples on Firebase Hosting (the default GitHub Pages host is rate-limited).
  - Load the MF layer for every 3rd note first, then fill in the rest in the background.
  - Total size is **UNVERIFIED** (possibly tens of MB), so mind the Hosting transfer quota (§7.9).
- **Metronome:** synthesised clicks (accent on beat 1). **SFX:** stars play C5 / E5 / G5 on the piano itself.

---

## 7. Technical architecture

### 7.1 Stack (npm names; versions from the repo's package.json, not re-checked on npm this session)

| Concern | Choice |
|---|---|
| App | `react@^19.3`, `react-dom`, `typescript@^5.9`, `vite@^8.4`, `@vitejs/plugin-react` |
| State | `zustand@^5.1` |
| Local DB | `dexie@^4.4` (IndexedDB); tests use `fake-indexeddb` |
| Firebase | `firebase@^13.4`, modular: `firebase/app`, `firebase/auth`, `firebase/firestore` |
| PWA | `vite-plugin-pwa@^2.0` (Workbox, **injectManifest** strategy for the share-target handler) |
| MIDI | `@tonejs/midi@2.0.28` + `midi-file@1.2.4` fallback; export via `@tonejs/midi` or `midi-writer-js@3.2.1` |
| Zip | `fflate@^0.8` (.mxl, gzip of original files) |
| Rendering | Canvas 2D (own renderer `src/render/stage.ts`, `fx.ts`, `staff.ts`). Switch to WebGL (e.g. `pixi.js`) only if frame budgets fail |
| Sheet music (SHOULD) | `opensheetmusicdisplay@^3.0.0` (BSD-3; published 2026-11-21; breaking changes from 2.x; about 1.5 MB, lazy-loaded) [osmd]. Fallback `verovio@6.4.1` (LGPL) [verovio]. `vexflow@5.11.0` (MIT) only for small custom glyph strips [vexflow] |
| Mic | own AudioWorklet + Worker; `pitchy` (MIT) [pitchy]; `fft.js` (MIT, **UNVERIFIED** version) |
| Optional | `abcjs@^6.7.3` (COULD), `@spotify/basic-pitch@1.0.1` (COULD; pulls tfjs 3.x; lazy-load), `smplr@^1.3.0` (SHOULD), `webmidi@3.3.1` (not needed; native API is enough) [webmidi-js] |
| UI | `lucide-react` icons; `@fontsource-variable/lexend`, `@fontsource/noto-music`; own particle code (prefer this over `canvas-confetti`) |
| Tests | `vitest`, `jsdom`; add `@playwright/test` for end-to-end tests (version **UNVERIFIED**) |
| Avoid | `webaudiofont` (GPL), `@magenta/music` (stale and heavy), any GPL or AGPL code in the client bundle |

**Firebase services on the Spark plan:**
- **Hosting**, including preview channels.
- **Authentication:** Anonymous + Google.
- **Cloud Firestore.**
- Optionally **Remote Config** for tuning constants such as star thresholds (free; background knowledge).
- **Not used:**
  - **Cloud Storage:** new projects need the Blaze plan (the brief states this; I could not re-verify the details, **UNVERIFIED** this session);
  - **Cloud Functions** (Blaze);
  - Analytics, to avoid tracking minors.

### 7.2 Module map (matches `src/core/contracts.ts`)
- `src/import/*`: sniffing, `midi.ts`, `musicxml.ts`, `handsplit.ts`, `quantize.ts`, `sections.ts`, `difficulty.ts`, `levels.ts`, `analyze.ts` (`finalizeSong`); all run in `import.worker.ts`.
- `src/audio/*`: `AudioEngine` (sampler, voices, envelope, metronome, sfx, timebase).
- `src/input/*`: `InputHub`, `midi.ts` (Web MIDI with timeout), `ble.ts` (SHOULD), `touch.ts`, `mic/worklet.ts`, `mic/analyzer.worker.ts`, `calibration.ts`.
- `src/practice/*`: `PracticeEngine` (modes, matching, scoring, loop, coach), `path.ts` (learning-path steps, mastery), `gamify.ts` (XP, streak, badges).
- `src/render/*`: stage (highway + keyboard + HUD canvas layers), `staff.ts`, `fx.ts` (particle pool, glow sprites), `theme.ts`.
- `src/data/*`: Dexie schema, repository, sync (outbox), Firestore codec.
- `src/ui/*`: screens and components (React), i18n dictionaries per screen.

### 7.3 Threads
- **Main thread:** React UI and the canvas loop driven by rAF.
- **Import worker:** parsing and analysis.
- **Mic:** AudioWorklet → MessagePort → analyzer worker.
- **Basic Pitch** (COULD): its own worker (WebGL in a worker needs OffscreenCanvas; Chrome Android 69+).

### 7.4 Data model and Firestore layout
```
users/{uid}                                   { createdAt, lastSeenAt }
users/{uid}/profiles/{pid}                    { name, avatar, color, kids, settings (non-device), xp, level,
                                                streakWeeks, lastPracticeWeek, freezes, badges{id:ts}, dailyGoalMin, updatedAt }
users/{uid}/songs/{songId}                    { title, artist, source, encVersion, notesPacked: Bytes,
                                                tempos[], timeSigs[], keySigs[], sections[], lengthBeats,
                                                difficulty, levelDifficulty{easy,medium,original}, tags[], coverHue,
                                                analysisVersion, handOverrides?: Bytes, createdAt, updatedAt, deleted }
users/{uid}/songFiles/{songId}                { name, mime, size, gz: Bytes (fflate gzip, ≤ 900 KB), sha256 }
users/{uid}/profiles/{pid}/progress/{songId}  { best{ "<level>:<section|all>:<hands>:<mode>": {stars,accuracy,score,at} },
                                                crowns{easy,medium,original}, lastPlayedAt, totalPracticeSec, playCount, updatedAt }
users/{uid}/profiles/{pid}/sessions/{id}      PracticeSessionLog + {level, sectionId}
users/{uid}/devices/{deviceKey}               { label, latencyMs{route→ms}, mic{noiseFloor, tuningCents, leakDb, sensitivity}, updatedAt }
```
- **Firestore cannot store arrays nested directly inside arrays**, so notes are **packed into Bytes**:
  - 12 bytes per note: `midi u8 · flags u8 (hand bit, finger 3 bits) · vel u8 · reserved u8 · start f32 (beats) · dur f32`.
  - 2,000 notes come to about 24 KB, well under the 1 MiB document limit (background knowledge).
  - If a song's packed notes exceed about 900 KB, split them into `songs/{id}/chunks/{n}`.
- **Levels are not stored.** They are recomputed deterministically on the device and cached in Dexie. A change in `analysisVersion` triggers recomputation.

### 7.5 Security rules (starting point)
```
rules_version = '2';
service cloud.firestore {
  match /databases/{db}/documents {
    function isOwner(uid) { return request.auth != null && request.auth.uid == uid; }
    match /users/{uid}/songs/{songId} {
      allow read, delete: if isOwner(uid);
      allow create, update: if isOwner(uid) && request.resource.data.notesPacked.size() < 1000000;
    }
    match /users/{uid}/songFiles/{songId} {
      allow read, delete: if isOwner(uid);
      allow create, update: if isOwner(uid) && request.resource.data.gz.size() < 950000;
    }
    match /users/{uid}/{document=**} { allow read, write: if isOwner(uid); }
  }
}
```

### 7.6 Auth and profiles
- Anonymous sign-in at first launch.
- **Linking to Google:** `linkWithPopup`, with `linkWithRedirect` as a fallback for the installed PWA. Set `authDomain` to the app's own Hosting domain so `/__/auth/handler` is same-origin, which avoids problems with blocked third-party storage (background knowledge, **UNVERIFIED** on Samsung Internet).
- Profiles are documents under the account. A kids flag is used instead of birthdates, so the app stores minimal data about minors (GDPR/AVG).

### 7.7 Sync (local-first)
- Dexie is the source of truth on the device. Every change writes to Dexie and an **outbox**, and is pushed to Firestore debounced by 5 s (immediately at session end).
- On startup or login, pull documents where `updatedAt > lastPulledAt` per collection.
- **Conflict rules:**
  - **progress.best** merges per step key with max(stars, then accuracy);
  - totals take the max;
  - everything else is last-write-wins on `updatedAt`.
- Deletions are tombstones (`deleted: true`), purged after 30 days.
- The streak is derived from session logs, so it is robust across devices.

### 7.8 PWA and offline
**Manifest:**
```json
{ "name": "Klavio", "short_name": "Klavio", "start_url": "./", "scope": "./",
  "display": "fullscreen", "display_override": ["fullscreen","standalone"],
  "orientation": "landscape", "background_color": "#08070C", "theme_color": "#15121B",
  "icons": [{ "src": "icons/icon-192.png", "sizes": "192x192", "purpose": "any maskable" },
            { "src": "icons/icon-512.png", "sizes": "512x512", "purpose": "any maskable" }],
  "share_target": { "action": "./share", "method": "POST", "enctype": "multipart/form-data",
                    "params": { "files": [{ "name": "file", "accept": ["*/*"] }] } } }
```
- The share-target POST is handled in the service worker: store the file in IndexedDB, then redirect to `/import?shared=1`.
- **On the "Start" tap:**
  - `requestFullscreen({navigationUI:'hide'})`, then `await screen.orientation.lock('landscape')` in try/catch. Lock needs fullscreen or installed mode [fullscreen][orientation-spec].
  - The Samsung Internet PWA fullscreen issue is a known risk [samsung-pwa-fullscreen].
- **Wake lock:** `navigator.wakeLock.request('screen')` while in the player; re-request on `visibilitychange`; release on pause or exit. Supported in Chrome 84+ and Samsung Internet 14+ [wakelock].
- **Installation:**
  - Chrome (with Google services) and Samsung Internet (on Galaxy devices) create WebAPKs [pwa-installable][samsung-pwa-docs].
  - Show an in-app "Installeer" button via `beforeinstallprompt`; for Samsung Internet, show instructions for the "+" icon.
- **Precache:** app shell, fonts, the 30 piano samples (2 MB) and the built-in songs. **Runtime cache:** lazy chunks (OSMD, abcjs, Basic Pitch model).
- Song data lives in Dexie, so the app works fully offline after the first load, except for sign-in.

### 7.9 Firebase Spark budget (quotas from background knowledge, **UNVERIFIED** this session)
- **Assumed quotas:**
  - Firestore: 1 GiB stored; 50k reads, 20k writes and 20k deletes per day; about 10 GiB/month egress.
  - Hosting: 10 GB storage; about 360 MB/day transfer.
- **Typical household of 4** practising daily:
  - fewer than 1,000 reads and 200 writes per day;
  - 100 songs × about 30 KB = 3 MB stored.
- **Hosting:** a first install is about 4–6 MB, so about 60 fresh installs per day fit. **A full SplendidGrandPiano sample set could take a large share of the daily transfer**, so load it progressively and only on request.

### 7.10 Performance budgets
- **Cold start to an interactive Home:** ≤4 s on the first visit; ≤1.2 s when installed and cached.
- **Initial JS:** ≤350 KB gzip. Lazy-load Firestore after the first paint, and lazy-load OSMD, abcjs and tfjs.
- **Player:** ≥60 fps guaranteed, 90 fps target on 90 Hz panels. Particle pool ≤300; glow sprites cached; no per-frame allocations; text label atlas cached.
- **Input to visual:** ≤1 frame. **Touch to sound:** measure; target ≤60 ms (**UNVERIFIED** feasibility).
- **Memory:** ≤300 MB.

### 7.11 Testing
- **Unit (vitest):** parsers on the test corpus; hand split; quantise; sections; difficulty anchors; levels; scoring; the Firestore codec round-trip; the mic analyzer on recorded WAV fixtures.
- **End-to-end (Playwright):** Chrome with a 1280×800 viewport at DPR 2; a mocked `navigator.requestMIDIAccess` that injects events; visual-regression screenshots of the player states.
- **On device:** Appendix B, run by the user.

### 7.12 Environments and deployment
- `dev`: Vite on localhost.
- `preview`: a Firebase Hosting **preview channel** per build. **This URL is the test environment to give the user.**
- `prod`: `<project>.web.app`.
- **Optional CI:** GitHub Actions with the Firebase hosting-deploy action for PR previews. Needs a service-account secret supplied by the user.

### 7.13 Notes for the current codebase
1. `DEFAULT_SETTINGS.rightHandColor` and `leftHandColor` (`#38BDF8` / `#FB7185`) contradict `theme.ts` (`#3D8BFF` / `#2ED47A`). Rose is too close to the wrong-note red `#FF4D4F`. **Use the theme values.**
2. `StepKey` lacks the level. Extend it to `${level}:${section|'all'}:${hands}:${mode}`.
3. `PracticeMode` should add `'perform'` (MUST, as the Optreden preset) and `'follow'` (SHOULD).
4. `latencyMs`, `midiInputId` and `micSensitivity` are per device. Move them out of the synced `AppSettings` into the `devices/{deviceKey}` record.
5. Add `analysisVersion`, `levelDifficulty` and `handOverrides` to `Song`.
6. `.firebaserc` has no project id (§0). `firebase.json` needs `firestore.rules` and `firestore.indexes.json` files. Add `bluetooth=(self)` to the Permissions-Policy if S6 is built.
7. Add the Salamander CC-BY credit, plus Lexend, Noto Music and library licences, to the licences page once provenance is confirmed.

---

## 8. Risks and mitigations

| # | Risk | Likelihood / impact | Mitigation |
|---|---|---|---|
| R1 | Mic detection misses notes or chords (the top complaint across apps) [trustpilot-joytunes] | High / High | MIDI is first-class; score-informed engine; calibration; "heard" display; Doorgaan escape; Soepel chords; recorded test corpus; neural upgrade path (C3) |
| R2 | Samsung Internet Web MIDI hangs [samsung-midi-hang] | Medium / High | 5 s timeout; recommend Chrome; test both browsers |
| R3 | BLE-MIDI invisible to Chrome [chromium-ble] | High / Medium | USB first; pairing guide; Web Bluetooth beta |
| R4 | High or variable audio latency on Android; Bluetooth headphones | Medium / High | Audio-clock scheduling; `getOutputTimestamp` mapping; tap calibration per output route; Bluetooth warning; wider mic windows |
| R5 | MIDI files without hand info, or messy performed MIDI [ltm-import][musescore-split] | High / Medium | Hand-split algorithm + split line + tap-to-flip; quantise option; recommend MusicXML |
| R6 | MusicXML variety (repeats, voltas, grace notes, odd exports) [musescore-garbled] | Medium / Medium | Test corpus of MuseScore exports; Verovio fallback; MIDI timing fallback |
| R7 | `@tonejs/midi` hangs or bugs [tonejs-midi-187] | Medium / Medium | Worker + timeout + `midi-file` fallback |
| R8 | Copyright on uploaded songs | Medium / High | Private storage only; terms; takedown contact; public-domain-only built-in library; legal review before any sharing |
| R9 | Firebase plan limits; Cloud Storage needs Blaze | Low / Medium | Everything in Firestore as packed Bytes; originals gzip-compressed ≤900 KB; local-first; progressive sample loading |
| R10 | Anonymous account data lost when site data is cleared | Medium / High | Prompt to link Google after the first import; library export; sync status indicator |
| R11 | Canvas performance at 90–120 Hz with glow and particles | Medium / Medium | Sprites instead of `shadowBlur`; particle pool; adaptive quality (drop particles if p95 frame time exceeds 14 ms); WebGL fallback |
| R12 | Audio glitches (worklet thread isn't real-time priority) [worklet-pattern] | Medium / Medium | Copy-only worklet; analysis in a worker; no allocations in `process()` |
| R13 | Fullscreen or orientation not honoured (Samsung PWA) [samsung-pwa-fullscreen] | Medium / Low | Responsive layout; "Draai je tablet" overlay; recommend the installed Chrome WebAPK |
| R14 | Falling notes become a crutch [staffreader] | Medium / Medium | Beide view; Leestrainer fading; staff noteheads; flash cards |
| R15 | Licence contamination (GPL/AGPL) | Low / High | Allow-list of MIT, BSD, Apache, ISC, OFL and LGPL (unmodified, separate file); a licence check in CI |
| R16 | Real viewport differs (desktop mode, DPR) [androidcentral-desktop] | Medium / Medium | Fluid layout 1024–1600; device-info screen; measure on the device |
| R17 | Children's privacy (GDPR/AVG) | Low / Medium | Kids flag only; no analytics; minimal profile data |
| R18 | Scope creep, single maintainer | High / Medium | Strict MUST list; feature flags; COULD items stay out of v1 |
| R19 | No device or hardware access for the builder | Certain / High | Appendix B checklist; mocked MIDI end-to-end tests; WAV-fixture mic tests; user feedback loop through the preview URL |

---

## 9. Open questions for the user
1. Which Galaxy Tab model, and which Android and Chrome versions?
2. What do you play on: a digital piano (which model; USB or Bluetooth), an acoustic piano, or none?
3. Who will use the app (ages)? Are kids profiles needed?
4. Is Google sign-in OK for backup and sync across devices, or anonymous only?
5. Is the name "Klavio" OK?
6. Will you create the Firebase project (free Spark plan) and deploy it yourself, or provide deploy credentials through the secure flow?
7. Which 3–5 songs do you want to learn first? If you have the files, they become the test corpus.
8. Should accompaniment play through the tablet speaker, or through the digital piano via MIDI out (COULD C7)?

---

## Appendix A: Dutch/English UI glossary

| Dutch (default) | English |
|---|---|
| Mijn nummers / Nummer toevoegen | My songs / Add song |
| Luisteren · Leren · Meespelen · Optreden · Volg mij | Listen · Learn · Play along · Perform · Follow me |
| Rechterhand (R) · Linkerhand (L) · Beide handen | Right hand · Left hand · Both hands |
| Makkelijk · Gemiddeld · Origineel | Easy · Medium · Original |
| Deel · Leerpad · Volgende stap | Section · Learning path · Next step |
| Notenregen · Notenbalk · Beide | Falling notes · Staff · Both |
| Tempo · Herhalen (lus) · Metronoom · Aftellen | Tempo · Loop · Metronome · Count-in |
| Perfect · Goed · Te vroeg · Te laat · Gemist · Fout | Perfect · Good · Too early · Too late · Missed · Wrong |
| Opnieuw · Oefen lastige stukjes | Again · Practise weak spots |
| Sterren · Gemeesterd! · Nieuw record! | Stars · Mastered! · New best! |
| Weekreeks · Bevriezer · Dagdoel · Niveau | Weekly streak · Streak freeze · Daily goal · Level |
| Verbinden · Microfoon kalibreren · Speel mee op de klik | Connect · Calibrate microphone · Play along with the click |
| Notennamen · Vingerzetting · Hint tonen | Note names · Fingering · Show hint |
| Kleurenblind-modus · Minder beweging | Colour-blind mode · Reduce motion |
| Draai je tablet · Doorgaan · Gehoord | Rotate your tablet · Continue · Heard |
| Ritme rechttrekken · Handen omwisselen | Straighten rhythm (quantise) · Swap hands |

## Appendix B: On-device test checklist (for the user, about 20 minutes, on the preview URL)
1. Open the preview URL in Chrome. Note window size, DPR, browser and `outputLatency` from Instellingen → Over → Apparaat-info.
2. Install the app (Chrome menu "App installeren"; Samsung Internet "+" icon). Launch it from the home screen. Is it fullscreen? Is it locked to landscape?
3. USB-MIDI via USB-C OTG:
   - Does the permission prompt appear?
   - Does the device name appear within 2 s?
   - Do keys and the sustain pedal light up?
   - Repeat in Samsung Internet and note any hang.
4. Bluetooth piano (if you have one): pair it in Android, then check whether Chrome sees it. Try the beta button.
5. Mic calibration in a quiet room. Then, in Leren mode:
   - play the scale C4–C5 slowly, and the triads C-E-G, F-A-C and G-B-D;
   - do this once with the speaker playing the other hand and once with wired headphones;
   - count the misses.
6. Run "Speel mee op de klik" for speaker and headphones, and note the values.
7. Touch keyboard: glissando, 3-finger chords. Is there any noticeable delay?
8. A 10-minute Leren session without touching the screen: does the screen stay on?
9. Airplane mode: relaunch and play a saved song.
10. FPS meter (Instellingen → Over) during a dense song: is it ≥60?
11. Import a MuseScore .mid and an .mxl. Share a file from the Files app into Klavio (once S8 is built).
12. Link a Google account from the installed app. Does the popup or redirect work?

## Appendix C: Sources
- sp-library: https://piano-help.hellosimply.com/en/articles/7943809-how-does-the-song-library-work
- sp-basics: https://piano-help.hellosimply.com/en/articles/7943490-learning-with-simply-piano-the-basics
- sp-play: https://piano-help.hellosimply.com/en/articles/7943680-understanding-play
- sp-menu: https://piano-help.hellosimply.com/en/articles/16945914-simply-piano-song-library-menu-navigation
- sp-stars: https://piano-help.hellosimply.com/en/articles/7943591-understanding-star-levels
- sp-streak: https://piano-help.hellosimply.com/en/articles/15496066-how-do-streaks-work-in-simply-piano
- sp-workouts: https://piano-help.hellosimply.com/en/articles/7939170-what-are-5-minute-workouts
- sp-challenges: https://piano-help.hellosimply.com/en/articles/12175788-simply-piano-challenges
- sp-xp: https://piano-help.hellosimply.com/en/articles/15913867-how-do-xp-and-rewards-work-kids-profiles
- sp-profiles: https://piano-help.hellosimply.com/en/articles/2749747-multiple-profiles-basics-and-pricing
- sp-os: https://piano-help.hellosimply.com/en/articles/9174659-supported-os-versions-simply-piano
- sp-usb-android: https://piano-help.hellosimply.com/en/articles/2627948-connecting-a-usb-midi-cable-to-an-android-device
- sp-android-midi: https://welcome.hellosimply.com/android-midi-page
- sp-bt: https://piano-help.hellosimply.com/en/articles/8147838-connect-to-midi-over-bluetooth
- sp-cant-hear: https://piano-help.hellosimply.com/en/articles/5834411-the-app-can-t-hear-me-play-what-can-help
- sp-mic-tips: https://help.joytunes.com/en/articles/6210583-ways-to-improve-note-recognition-in-simply-piano-for-ios-acoustic-piano
- sp-paths: https://piano-help.hellosimply.com/en/articles/2791299-soloist-and-chords-choosing-a-course-path
- sp-blog-library: https://www.hellosimply.com/blog/piano-learning-app/simply-piano-song-library/
- sp-sheet: https://www.hellosimply.com/sheet-music
- sp-xr-calcalist: https://www.calcalistech.com/ctechnews/article/skwzeliqyl
- sp-illustration: https://creativepool.com/marta-mi/projects/simply-illustration-system-and-animations-for-simpy-
- aleph-rebrand: https://medium.com/aleph-vc/brand-evolution-through-a-product-methodology-from-joytunes-to-simply-24e766e39341
- joytunes-musicsense: https://medium.com/joytunes/a-look-under-the-hood-of-simply-piano-part-2-3ba3cafa1bbf
- patent-crowd: https://patentsgazette.uspto.gov/week09/OG/html/1532-1/US12243437-20250304.html
- pianodreamers: https://www.pianodreamers.com/simply-piano-review/
- knowyourinstrument: https://www.knowyourinstrument.com/simply-piano-review/
- musicradar-sp: https://www.musicradar.com/reviews/simply-piano-review
- pianistscompass-sp: https://pianistscompass.com/?p=9588
- trustpilot-joytunes: https://ca.trustpilot.com/review/joytunes.com
- staffreader: https://blog.staffreader.app/simply-piano-doesnt-teach-reading/
- pianoers-sp: https://pianoers.com/simply-piano-review-the-honest-truth-about-learning-piano-with-an-app
- pianostartguide: https://www.pianostartguide.com/simply-piano-pricing/
- growthwaves: https://www.growthwaves.io/p/i-tested-simply-pianos-funnel-with
- americansongwriter: https://americansongwriter.com/simply-piano-review/
- learnopoly: https://learnopoly.com/simply-piano-review/
- violetrecording: https://violetrecording.com/simply-piano-review/
- unstar: https://unstar.app/blog/yousician-simply-piano-flowkey-fender-play-music-learning-apps-ranked-2026
- songscription-alt: https://www.songscription.ai/blog/simply-piano-alternatives
- synthesia-labels: https://synthesia.app/support/guide/labels
- synthesia-hands: https://synthesia.app/support/guide/assignHands
- synthesia-home: https://synthesiagame.com/
- pianoers-synthesia: https://pianoers.com/synthesia-piano-review/
- yousician-notation: https://support.yousician.com/hc/en-us/articles/208678605-Notation-options-in-piano
- yousician-score: https://support.yousician.com/hc/en-us/articles/208014795-How-song-score-is-calculated
- melodics-scoring: https://www.melodics.com/support-articles/support-scoring
- pianomarvel-uploads: https://pianomarvel.com/uploads/documentation
- pianomarvel-play: https://pianomarvel.com/feature/play-mode
- musescore-garbled: https://musescore.org/en/node/325587
- flowkey-trustpilot: https://uk.trustpilot.com/review/flowkey.com?page=4
- skoove-review: https://www.digitaldjtips.com/reviews/skoove/
- playground-trustpilot: https://ca.trustpilot.com/review/playgroundsessions.com?page=7
- ltm-import: https://latouchemusicale.crunch.help/english/how-do-i-import-a-song-in-midi-format-to-la-touche-musicale
- pianovision: https://www.meta.com/experiences/pianovision/5271074762922599/
- pianobooster: https://github.com/pianobooster/PianoBooster
- neothesia: https://github.com/PolyMeilex/Neothesia
- pianosoloist: https://www.producthunt.com/products/piano-soloist
- midipiano: https://alternativeto.net/software/midipiano-app/about/
- fallingnotes: https://alternativeto.net/software/falling-notes/about/
- dev-osmd-player: https://dev.to/linmingren/a-midi-player-that-shows-you-the-sheet-music-and-lets-you-play-along-on-a-virtual-piano-492m
- soundslice: https://www.soundslice.com/features
- musescore-split: https://musescore.org/en/node/116451
- musescore-dl: https://intercom.help/musescore/en/articles/8535931
- piano-paper: https://www.uni-ulm.de/fileadmin/website_uni_ulm/iui.inst.100/1-hci/hci-paper/2014/2014-gugenheimer-piano.pdf
- unhearable: https://arxiv.org/abs/2601.16708
- aaai-feedback: https://ojs.aaai.org/index.php/AAAI/article/view/34539/36694
- jnd-latency: https://epub.uni-regensburg.de/59003/1/JND_Audio_Latency.pdf
- pmc-latency: https://www.ncbi.nlm.nih.gov/pmc/articles/PMC3911931/
- juice: https://itch.io/blog/1059831/making-a-game-feel-juicy-with-simple-effects
- sonolus: https://wiki.sonolus.com/getting-started/explore/result-screen
- colorblind-smashing: https://smashingmagazine.com/2024/02/designing-for-colorblindness
- colorblind-okabe: https://davidmathlogic.com/colorblind
- samsung-tab: https://www.samsung.com/us/support/answer/ANS10005059/
- gsmarena-s10fe: https://m.gsmarena.com/samsung_galaxy_tab_s10_fe-13761.php
- androidcentral-desktop: https://androidcentral.com/tablets/chrome-browser-desktop-mode-default-premium-tablets
- mdn-dpr: https://developer.mozilla.org/en-US/docs/Web/API/Window.devicePixelRatio
- caniuse-midi: https://caniuse.com/midi
- chrome-midi-perm: https://developer.chrome.com/blog/web-midi-permission-prompt.md.txt
- samsung-midi-hang: https://forum.developer.samsung.com/t/web-midi-api-requesting-midi-access-promise-doesnt-resolve/23572
- w3c-webmidi: https://www.w3.org/TR/2026/WD-webmidi-20261031/
- chromium-ble: https://issues.chromium.org/issues/40480119
- adafruit-ble: https://learn.adafruit.com/web-ble-midi?view=all
- webdev-outputlatency: https://web.dev/articles/audio-output-latency
- android-latency-ndk: https://developer.android.com/ndk/guides/audio/output-latency.html
- android-latency-blog: https://android-developers.googleblog.com/2021/03/an-update-on-androids-audio-latency.html
- android-cdd: https://android.googlesource.com/platform/compatibility/cdd/+/android-cts-9.0_r3/5_multimedia/5_6_audio-latency.md
- chrome-adaptive-buffer: https://groups.google.com/a/chromium.org/g/blink-dev/c/dTQniJNVVMY/m/hPFwY1fbBQAJ
- moz-aec: https://bugzilla.mozilla.org/show_bug.cgi?id=987186
- webrtc-agc: https://groups.google.com/g/discuss-webrtc/c/PDZYMzAI-_Y
- chrome-aec: https://developer.chrome.com/blog/more-native-echo-cancellation?hl=en
- ismir-score-informed: https://archives.ismir.net/ismir2016/paper/000123.pdf
- benetos-tutor: https://openaccess.city.ac.uk/id/eprint/2094/1/1569573877.pdf
- onset-piano: https://krishnasubramani.web.illinois.edu/data/Energy-Weighted%20Multi-Band%20Novelty%20Functions%20for%20Onset%20Detection%20in%20Piano%20Music.pdf
- inharmonicity: https://en.wikipedia.org/wiki/Inharmonicity
- pitchy: https://github.com/ianprime0509/pitchy
- basic-pitch-ts: https://github.com/spotify/basic-pitch-ts
- basic-pitch-inference: https://raw.githubusercontent.com/spotify/basic-pitch-ts/main/src/inference.ts
- jit-mpe: https://raw.githubusercontent.com/Frieve-A/jit-mpe/main/README.md
- magenta: https://www.npmjs.com/package/@magenta/music
- worklet-pattern: https://developer.chrome.com/blog/audio-worklet-design-pattern
- moz-worklet: https://hacks.mozilla.org/2020/05/high-performance-web-audio-with-audioworklet-in-firefox/
- mdn-outputts: https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/getOutputTimestamp
- wakelock: https://web.dev/blog/screen-wake-lock-supported-in-all-browsers
- fullscreen: https://web.dev/articles/fullscreen
- orientation-spec: https://www.w3.org/TR/screen-orientation/
- pwa-installable: https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_Installable
- samsung-pwa-fullscreen: https://forum.developer.samsung.com/t/pwa-not-displaying-in-fullscreen/29558
- samsung-pwa-docs: https://samsunginternet.github.io/docs/progressive-web-apps
- tonejs-midi: https://www.npmjs.com/package/@tonejs/midi
- tonejs-midi-187: https://github.com/Tonejs/Midi/issues/187
- midi-file: https://www.npmjs.com/package/midi-file
- osmd: https://www.npmjs.com/package/opensheetmusicdisplay
- verovio: https://www.npmjs.com/package/verovio
- vexflow: https://www.npmjs.com/package/vexflow
- abcjs: https://www.npmjs.com/package/abcjs
- smplr: https://www.npmjs.com/package/smplr
- splendid: https://github.com/sfzinstruments/SplendidGrandPiano
- salamander: https://github.com/Tonejs/audio/tree/master/salamander
- webaudiofont: https://www.npmjs.com/package/webaudiofont
- mdn-bcd: https://github.com/mdn/browser-compat-data
- homr: https://github.com/liebharc/homr
- audiveris: https://github.com/Audiveris/audiveris
- webmidi-js: https://www.npmjs.com/package/webmidi
- midi-writer: https://www.npmjs.com/package/midi-writer-js

Relevant local files: /home/user/klavio/src/core/types.ts, /home/user/klavio/src/core/contracts.ts, /home/user/klavio/src/render/theme.ts, /home/user/klavio/firebase.json, /home/user/klavio/.firebaserc, /home/user/klavio/public/samples/piano/ (30 MP3s, 2.0 MB).