# Klavio online zetten (Firebase) en op de Galaxy Tab installeren

Klavio is een web-app (PWA). Je opent hem in Chrome op de Galaxy Tab en zet hem daarna op het
startscherm. Daar werkt hij als een gewone app: schermvullend, in liggende stand en ook offline.

De app werkt meteen zonder account. Alles wordt op de tablet zelf bewaard. Firebase is nodig
voor twee dingen:

1. **Hosting**: een vast https-adres zoals `https://klavio-xxxx.web.app`. Microfoon en MIDI
   werken alleen via https.
2. **Back-up en synchronisatie** (optioneel): je nummers en voortgang in Firestore, gekoppeld
   aan een Google-account of een anoniem account.

---

## 1. Firebase-project aanmaken (eenmalig, ±5 minuten, in de browser)

1. Ga naar <https://console.firebase.google.com> en klik **Project toevoegen**. Kies bijvoorbeeld
   de naam `klavio`. Google Analytics heb je niet nodig.
2. **Authentication**: ga naar *Build → Authentication → Aan de slag*. Zet onder
   *Sign-in method* **Anoniem** en **Google** aan.
3. **Firestore**: ga naar *Build → Firestore Database → Database maken*. Kies **productiemodus** en
   locatie `eur3 (europe-west)`. De beveiligingsregels staan in de repo (`firestore.rules`) en
   worden bij het deployen meegestuurd.
4. Noteer de **project-ID**. Die staat onder *Projectinstellingen*, bijvoorbeeld `klavio-1a2b3`.

Klavio heeft geen Cloud Storage nodig (dat vraagt om het betaalde Blaze-abonnement). Nummers
staan compact in Firestore, dus het gratis Spark-abonnement is genoeg.

## 2a. Deployen vanaf je eigen computer (Firebase CLI)

**Snelste weg (Windows):** haal de code op en draai het script. Het regelt login, project,
web-app, Firestore-database, testen, bouwen en online zetten:

```powershell
cd D:\TechBazen
git clone https://github.com/techbazen/klavio
cd klavio
powershell -ExecutionPolicy Bypass -File scripts\deploy-firebase.ps1
```

Later bijwerken: `git pull` en hetzelfde script nog eens draaien.

Of stap voor stap, in een terminal in de map van het project:

```bash
npm ci                      # eenmalig: afhankelijkheden installeren
firebase login              # eenmalig
firebase use --add          # kies je project, alias: default
npm run build               # maakt de map dist/
firebase deploy --only hosting,firestore
```

Aan het eind toont de CLI het adres (`Hosting URL: https://<project-id>.web.app`).

## 2b. Of: automatisch deployen via GitHub (aanrader)

Na elke wijziging op `main` bouwt en test GitHub Actions de app en zet hem live. Bij een pull
request maakt hij een tijdelijke preview-link.

1. Voer in de projectmap eenmalig `firebase init hosting:github` uit en kies de repository
   `techbazen/klavio`. Dit maakt een service account aan en zet het geheim
   `FIREBASE_SERVICE_ACCOUNT_<PROJECT>` in GitHub. Hernoem het geheim naar
   **`FIREBASE_SERVICE_ACCOUNT`**, of maak het met die naam zelf aan onder
   *Settings → Secrets and variables → Actions*.
   Overschrijft de wizard `.github/workflows`? Zet dan de bestanden uit de repo terug.
2. Maak in GitHub onder *Settings → Secrets and variables → Actions → Variables* de variabele
   **`FIREBASE_PROJECT_ID`** aan, met je project-ID als waarde.
3. Wil je dat ook de Firestore-regels automatisch mee gaan? Geef het service account in
   [Google Cloud IAM](https://console.cloud.google.com/iam-admin/iam) dan ook de rollen
   *Firebase Rules Admin* en *Cloud Datastore Index Admin*. Zonder die rollen deploy je de regels
   eenmalig zelf met `firebase deploy --only firestore`.

## 3. Op de Galaxy Tab installeren

1. Open het adres (`https://<project-id>.web.app`) in **Chrome** op de tablet.
2. Tik op het menu ⋮ en dan **Toevoegen aan startscherm**, of **App installeren**.
3. Start Klavio vanaf het startscherm. De eerste keer worden de pianoklanken (±5 MB) geladen;
   daarna werkt alles ook offline.

### Piano aansluiten

- **USB-MIDI (aanrader)**: sluit de digitale piano met een USB-C-OTG-kabel aan op de tablet.
  Chrome vraagt één keer toestemming voor MIDI-apparaten. De noten worden dan exact en zonder
  vertraging herkend, inclusief aanslagsterkte en sustainpedaal.
- **Bluetooth-MIDI**: koppel de piano eerst in de Android-instellingen (of via de app van de
  fabrikant). Daarna verschijnt hij in Klavio als MIDI-apparaat.
- **Microfoon (akoestische piano)**: kies in *Instellingen → Piano verbinden* voor Akoestische
  piano en geef toestemming. Leg de tablet op de lessenaar. Gebruik *Vertraging meten* voor de
  beste timing. Werkt alleen via het https-adres, niet in de artefact-preview.
- **Echte piano, zonder meeluisteren**: gewoon oefenen. Klavio laat de noten zien; bij *Leren*
  tik je op het scherm (of druk je op een Bluetooth-bladomslagpedaal) voor de volgende noot, bij
  *Meespelen* lopen de noten in jouw tempo door. Geen sterren, wel oefentijd.
- **Zonder piano**: speel op het toetsenbord op het scherm (meerdere vingers tegelijk mogelijk).

## 4. Lokaal ontwikkelen

```bash
npm ci
npm run dev        # http://localhost:5173
npm test           # unit tests (vitest)
npm run build      # productie-build in dist/
npm run e2e        # end-to-end test op Galaxy Tab-formaat (na npm run build:preview)
```

## Problemen oplossen

- **Synchroniseren werkt niet**: controleer of Anoniem en Google aan staan bij Authentication en
  of Firestore is aangemaakt. In *Instellingen → Over → Diagnose kopiëren* staat wat er misging.
- **Google-inlog geeft "unauthorized domain"**: voeg je domein toe onder
  *Authentication → Settings → Authorized domains*. `<project>.web.app` staat er standaard al in.
- **Geen geluid**: zet het mediavolume van de tablet hoger (niet het belvolume) en tik één keer op
  het scherm. Android start audio pas na een aanraking.
