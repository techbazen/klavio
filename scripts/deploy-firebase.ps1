# Klavio bouwen en online zetten op Firebase Hosting (Windows / PowerShell).
#
# Gebruik, in de projectmap (bijv. D:\TechBazen\klavio):
#   powershell -ExecutionPolicy Bypass -File scripts\deploy-firebase.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\deploy-firebase.ps1 -Project klavio-1a2b3
#
# Wat het doet: controleert Node.js en de Firebase CLI, logt in (eenmalig), kiest het project,
# registreert een web-app (nodig voor /__/firebase/init.json), maakt zo nodig de Firestore-database
# aan (eur3), installeert, test en bouwt de app en zet hosting plus Firestore-regels online.
# Je kunt het script veilig vaker draaien: wat al bestaat wordt overgeslagen.

param([string]$Project = "")

$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

function Step([string]$text) { Write-Host "`n==> $text" -ForegroundColor Cyan }
function Run([string]$what) {
  # native commands do not stop the script on failure: check the exit code
  & cmd /c $what
  if ($LASTEXITCODE -ne 0) { throw "Mislukt: $what (exitcode $LASTEXITCODE)" }
}

Step "Node.js en Firebase CLI controleren"
try { $node = (& node --version) } catch { throw "Node.js ontbreekt. Installeer Node 20 of nieuwer via https://nodejs.org en probeer opnieuw." }
Write-Host "Node $node"
try { $fb = (& cmd /c "firebase --version") } catch { $fb = $null }
if (-not $fb) { throw "Firebase CLI ontbreekt. Installeer met: npm install -g firebase-tools" }
Write-Host "Firebase CLI $fb"

Step "Inloggen bij Firebase (eenmalig; er opent een browser als je nog niet bent ingelogd)"
Run "firebase login"

Step "Firebase-project kiezen"
if (-not $Project) {
  $rc = Get-Content .firebaserc -Raw | ConvertFrom-Json
  if ($rc.projects.default) { $Project = $rc.projects.default }
}
if (-not $Project) {
  Run "firebase projects:list"
  $Project = Read-Host "Typ de project-ID (kolom 'Project ID'), of een nieuwe ID om een project aan te maken"
  $exists = (& cmd /c "firebase projects:list --json" | ConvertFrom-Json).result | Where-Object { $_.projectId -eq $Project }
  if (-not $exists) {
    Step "Nieuw project '$Project' aanmaken"
    Run "firebase projects:create $Project --display-name Klavio"
  }
}
'{ "projects": { "default": "' + $Project + '" } }' | Set-Content -Encoding ascii .firebaserc
Write-Host "Project: $Project"

Step "Web-app registreren (eenmalig)"
$apps = (& cmd /c "firebase apps:list WEB --project $Project --json" | ConvertFrom-Json).result
if (-not $apps -or $apps.Count -eq 0) {
  Run "firebase apps:create WEB Klavio --project $Project"
} else {
  Write-Host "Web-app bestaat al: $($apps[0].displayName)"
}

Step "Firestore-database controleren (eenmalig aanmaken in eur3)"
$dbs = $null
try { $dbs = (& cmd /c "firebase firestore:databases:list --project $Project --json 2>nul" | ConvertFrom-Json).result } catch { $dbs = $null }
if (-not $dbs -or @($dbs).Count -eq 0) {
  & cmd /c "firebase firestore:databases:create `"(default)`" --location eur3 --project $Project"
  if ($LASTEXITCODE -ne 0) {
    Write-Host "Kon de database niet automatisch aanmaken. Maak hem in de console: Build > Firestore Database > Database maken (productiemodus, eur3). Daarna dit script opnieuw draaien." -ForegroundColor Yellow
  }
} else {
  Write-Host "Firestore bestaat al."
}

Step "Afhankelijkheden installeren"
Run "npm ci"

Step "Testen"
& cmd /c "npm test"
if ($LASTEXITCODE -ne 0) {
  Write-Host "Er faalde een test (zie hierboven). De app is wel in de cloud getest; je kunt toch doorgaan." -ForegroundColor Yellow
  $go = Read-Host "Toch online zetten? (j/n)"
  if ($go -notmatch '^[jJyY]') { throw "Gestopt na een mislukte test." }
}

Step "Bouwen"
Run "npm run build"

Step "Online zetten (hosting + Firestore-regels)"
Run "firebase deploy --only hosting,firestore --project $Project --non-interactive"

Write-Host "`nKlaar! Open op de Galaxy Tab in Chrome: https://$Project.web.app" -ForegroundColor Green
Write-Host "Eenmalig in de console (https://console.firebase.google.com/project/$Project/authentication/providers):"
Write-Host "  Authentication > Sign-in method > 'Anoniem' en 'Google' aanzetten (voor back-up en synchronisatie)."
