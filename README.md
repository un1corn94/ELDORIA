# Chroniken von Eldoria

Ein Fantasy-Rollenspiel in 3D, das direkt im Browser läuft.

- `public/index.html` – das komplette Spiel (eine einzige Datei)
- `public/test/` – **Testfassung** des Spiels (Adresse `/test/`) auf einem **eigenen Testserver**: eigene Konten, eigene Helden, eigene gemeinsame Welt (Spieler, Weltbosse, Ranglisten, Handel, Shop-Ereignisse) – nichts davon teilt sie mit der normalen Seite. Sie spricht den Server unter `/api/test/…` an und legt im Browser eigene Schlüssel (`eldoria_test_…`) an. Oben links steht „TESTSERVER“. Dazu Magier, Priesterin, Ritter und Assassine erscheinen als fertige 3D-Figuren mit ihren Waffen (Stab, Sonnenstab, zwei Schwerter, zwei Dolche). Dazu der Reiter „Skins“ im Charakterfenster mit dem ersten Figur-Skin (Weihnachtsrüstung des Ritters). Die normale Seite bleibt davon unberührt.
- `public/modell/` – die Dateien der 3D-Figuren (je Klasse `<klasse>.json` mit Netz, Skelett, Bewegungen und Waffe, dazu ein Bild der Figur und eines der Waffe), bisher nur von der Testfassung benutzt
- `public/welt3d/` – Probe für eine neue Weltgrafik, nur in der Testfassung: Haus, Laubbaum und Steppenwolf als fertige 3D-Modelle (je eine Netzdatei `.ew3` und ein Farbbild `.jpg`). In den Einstellungen der Testfassung lässt sich zur bisherigen Darstellung zurückschalten.
  Dazu die Monster der Smaragdebene als bewegte Modelle: `wolf.glb` und `eber.glb` (mit Vierbeiner-Skelett und den Bewegungen Stehen, Rennen, Sprung-Angriff, Sterben) und `schleim.glb` (ohne Skelett, wabbelt im Spiel). Erzeugt mit Meshy und mit `werkzeuge/glbtool.py` fürs Spiel verkleinert (Farbbild als JPG in der Datei, nur die gebrauchten Bewegungen).
  Dunkelwald: `goblin.glb` und `ork.glb` (Menschen-Skelett, Bewegungen aus Meshy, der Axthieb zugeschnitten), `spinne.glb` (Skelett aus Meshys intelligentem Rig, Bewegungen berechnet mit `werkzeuge/spinne_beweg.py`), dazu `tanne.glb` und `busch.glb` – sie ersetzen Tannen und Büsche in passenden Landschaften (Wald, Sumpf, Rabenmark bzw. auch Wiese, Dschungel, Strand, Moor) und werden dort leicht eingefärbt.
  Aschewüste: `skelett.glb` und `golem.glb` (Menschen-Skelett, der Bodenschlag zugeschnitten), `skorpion.glb` (intelligentes Rig, Bewegungen mit `werkzeuge/skorpion_beweg.py` berechnet), dazu `kaktus.glb` (alle Kakteen) und `stein.glb` (Sandstein für Wüste, Strand, Steppe und Salzebene).
  Fischseen der Herzlande (`SEE3D`): Wasser mit Tiefenverlauf und wandernden Wellen, Uferring, `schilf.glb` rundum (je Gebiet eingefärbt). Wiesensee: Seerosen und ein im Code gebauter Holzsteg mit Laterne; Waldsee: Seerosen, `stamm.glb` (Baumstamm, Moos/Rinde als Eckenfarben, weil Meshy kein Farbbild mehr liefern konnte) und Glühwürmchen; Wüstensee: `palme.glb` und Sandsteine. Dazu springende Fische mit Ringen.
- `netlify/server/` – der Server des Spiels (Netlify Server):
  - `index.mjs` – Anbindung an Netlify: WebSocket unter `/api/welt` (gemeinsame Welt), Konten unter `/api/konto`, Zustandsbericht bei normalem Aufruf von `/api/welt`. Dieselben Adressen unter `/api/test/…` gehören zum Testserver, der seine Daten im eigenen Speicher `eldoria-test` hat.
  - `welt.mjs` – die **gemeinsame Welt**: wer sieht wen, was wird wie oft weitergegeben. In die Welt kommt nur, wer mit einem Konto angemeldet ist, und nur mit einem Heldennamen aus diesem Konto.
  - `boss.mjs` – die **gemeinsamen Weltbosse**: Der Server führt Leben, Ort, Ziel und Fähigkeiten jedes Weltbosses; alle Spieler in der gemeinsamen Welt sehen und bekämpfen denselben Boss.
  - `mobs.mjs` – die **gemeinsamen Monster der Gebiete**: Jedes Spiel verteilt die Monster nach demselben Muster; der Server führt die Monster, die gerade jemand bekämpft, und merkt sich, welche besiegt sind und wann sie wiederkommen.
  - `konto.mjs` – die **Konten**: Name und Passwort (gespeichert wird nur ein Prüfwert des Passworts), bis zu acht Helden je Konto, jeder Heldenname gehört genau einem Konto. Die Daten liegen in Netlify Blobs (Speicher `eldoria-konten`, Frankfurt; Testserver: `eldoria-test`) und bleiben bei neuen Fassungen erhalten. Beim Speichern schickt das Spiel eine Kennung des Browsers mit: Ist der Stand im Konto nur deshalb neuer, weil derselbe Browser schon gespeichert hat (Antwort verloren, Speichern beim Neuladen), gilt das nicht als „woanders gespielt“. Ist derselbe Held in zwei Tabs offen, hört der ältere Tab sofort auf und bittet ums Neuladen.
- `werkzeuge/glbtool.py` – verkleinert eine Meshy-GLB fürs Spiel: `python3 glbtool.py EIN.glb AUS.glb 1024 meshyname=spielname[@von-bis] …` (mit `@von-bis` wird eine Bewegung zugeschnitten)
- `werkzeuge/spinne_beweg.py` – berechnet Stehen, Rennen und Angriff für Meshy-Spinnen ohne Bewegungen
- `werkzeuge/skorpion_beweg.py` – dasselbe für den Skorpion (Wechselschritt, pendelnder Schwanz, Stich über den Kopf)
- `netlify.toml` – sagt Netlify, dass der Ordner `public` veröffentlicht wird und Node 24 benutzt werden soll
- `package.json` – Abhängigkeiten: `@netlify/server` und `@netlify/blobs`

Ohne Konto kann man weiter allein spielen (Helden liegen dann nur auf dem Gerät) und private Räume mit Code benutzen (direkte Verbindung von Browser zu Browser, im Gruppenfenster).

Jede Änderung im Zweig `main` wird von Netlify automatisch übernommen und ist kurz danach online.
