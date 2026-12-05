# Chroniken von Eldoria

Ein Fantasy-Rollenspiel in 3D, das direkt im Browser läuft.

- `public/index.html` – das komplette Spiel (eine einzige Datei)
- `netlify/server/` – der Server der **gemeinsamen Welt**: Wer das Spiel auf der Netlify-Seite öffnet, landet automatisch in derselben Welt, sieht die anderen Spieler, kann chatten und Gruppen bilden. Monster, Beute und Spielstände bleiben bei jedem Spieler selbst.
  - `index.mjs` – Anbindung an Netlify Server (WebSocket unter `/api/welt`, Zustandsbericht bei normalem Aufruf derselben Adresse)
  - `welt.mjs` – die eigentliche Logik (wer sieht wen, was wird wie oft weitergegeben)
- `netlify.toml` – sagt Netlify, dass der Ordner `public` veröffentlicht wird und Node 24 benutzt werden soll
- `package.json` – einzige Abhängigkeit ist `@netlify/server`

Private Räume mit Code (direkte Verbindung von Browser zu Browser) gibt es weiterhin im Gruppenfenster.

Jede Änderung im Zweig `main` wird von Netlify automatisch übernommen und ist kurz danach online.
