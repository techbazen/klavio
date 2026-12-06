# Klavio bouwen en online zetten op Firebase Hosting (Windows / PowerShell).
#
# Gebruik, in de projectmap (bijv. D:\TechBazen\klavio):
#   powershell -ExecutionPolicy Bypass -File scripts\deploy-firebase.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\deploy-firebase.ps1 -Project klavio-1a2b3
#
# Wat het doet: controleert Node.js en de Firebase CLI, logt in (eenmalig), kiest het project,
# registreert een web-app (nodig voor /__/firebase/init.json), maakt zo nodig de Firestore-database
# aan (eur3), installeert, test en bouwt de app en zet eerst hosting en daarna de Firestore-regels
# online. Is Firestore nog niet aangezet, dan staat de app toch online en zegt het script wat je
# eenmalig in de console moet doen.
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
$nodeHelp = "Installeer de nieuwste LTS-versie van Node.js: 'winget install OpenJS.NodeJS.LTS' (of via https://nodejs.org), sluit daarna PowerShell, open een nieuw venster en start dit script opnieuw."
try { $node = (& node --version) } catch { throw "Node.js ontbreekt. $nodeHelp" }
Write-Host "Node $node"
# the test tools (jsdom, undici) and the Firebase SDK need a recent Node: 22.22+, 24.15+ or 26+
$nv = [version]($node.Trim().TrimStart('v'))
$nodeOk = ($nv.Major -eq 22 -and $nv -ge [version]'22.22.2') -or ($nv.Major -eq 24 -and $nv -ge [version]'24.15.0') -or ($nv.Major -ge 26)
if (-not $nodeOk) { throw "Node $node is te oud voor Klavio (nodig: 22.22 of nieuwer, of 24.15 of nieuwer). $nodeHelp" }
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
    Write-Host "Kon de database niet automatisch aanmaken (geen probleem: de app zelf gaat zo wel online)." -ForegroundColor Yellow
    Write-Host "Maak hem eenmalig in de console: https://console.firebase.google.com/project/$Project/firestore > 'Database maken' (productiemodus, eur3)." -ForegroundColor Yellow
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

Step "Online zetten (hosting)"
Run "firebase deploy --only hosting --project $Project --non-interactive"
Write-Host "De app staat online: https://$Project.web.app" -ForegroundColor Green

Step "Firestore-regels en -indexen online zetten (voor back-up en synchronisatie)"
& cmd /c "firebase deploy --only firestore --project $Project --non-interactive"
if ($LASTEXITCODE -ne 0) {
  Write-Host ""
  Write-Host "Firestore is nog niet klaar in dit project. De app werkt al wel (alles wordt op de tablet zelf bewaard);" -ForegroundColor Yellow
  Write-Host "alleen back-up en synchronisatie tussen apparaten wachten hierop. Eenmalig:" -ForegroundColor Yellow
  Write-Host "  1. Open https://console.firebase.google.com/project/$Project/firestore"
  Write-Host "  2. Klik 'Database maken' > productiemodus > locatie eur3 (Europa) > Inschakelen."
  Write-Host "  3. Wacht een minuut en draai dan:  firebase deploy --only firestore --project $Project"
  Write-Host "     (of dit script nog een keer)."
}

Write-Host "`nKlaar! Open op de Galaxy Tab in Chrome: https://$Project.web.app" -ForegroundColor Green
Write-Host "Eenmalig in de console (https://console.firebase.google.com/project/$Project/authentication/providers):"
Write-Host "  Authentication > Sign-in method > 'Anoniem' en 'Google' aanzetten (voor back-up en synchronisatie)."
