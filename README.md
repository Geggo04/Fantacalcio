# Fantacalcio Liga – Web-App (PWA)

Die Fantacalcio-App unserer Liga als Web-App fürs iPhone (und Android).

## Für die Freunde: App aufs Handy
**iPhone:** Link in **Safari** öffnen → unten **Teilen** (Quadrat mit Pfeil) → **Zum Home-Bildschirm** → Hinzufügen.
**Android:** Link in **Chrome** öffnen → Menü ⋮ → **App installieren** / **Zum Startbildschirm hinzufügen**.
Beim ersten Start den eigenen Namen wählen.

## Aufbau
- `index.html`, `app.js`, `app.css`, `core.js` – die App (gleich wie in der Android-Version)
- `data.js` – Teams, Spieler, Spielplan, Ergebnisse aus der Excel-Auswertung (aktueller Stand)
- `api/proxy.js` – Weiterleitung zu fantacalcio.it (nur fantacalcio.it erlaubt), läuft auf Vercel
- `sw.js`, `manifest.json`, `icons/` – damit sie sich wie eine App installieren lässt

## Neue Excel-Datei für alle
`data.js` ersetzen (Claude erzeugt sie aus der neuen .xls) und hochladen – Vercel veröffentlicht automatisch,
alle haben die neuen Daten beim nächsten Öffnen. Jeder kann aber auch selbst unter Einstellungen eine .xls laden.
