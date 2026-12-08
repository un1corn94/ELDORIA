// Chroniken von Eldoria – Welt-Ereignisse: der Takt
// Der Server gibt nur die Uhr vor: Alle zwei Stunden (zu jeder geraden Stunde, Zeit von Zürich) beginnt ein Ereignis,
// abwechselnd Schatzgoblin und Plünderzug, und dauert zehn Minuten. Wo es stattfindet und was dort steht, leitet jedes
// Spiel aus der Nummer des Ereignisses ab – die Gegner selbst laufen über die gemeinsamen Monster (Nummern ab 5900).
//
// Zum Spiel:  { t:'ev', id, k:'goblin'|'zug', r:<ms Rest, 0 = gerade keins>, n:<ms bis zum nächsten Beginn>, nk:<Art des nächsten> }
// Vom Spiel:  { t:'ev' }  – Stand erfragen

const ARTEN = ["goblin", "zug"];

export function createEvents({ players, send, now = Date.now, takt = 7200, dauer = 600, zone = "Europe/Zurich" } = {}) {
  takt = Math.max(20, Math.round(takt)); dauer = Math.max(5, Math.min(Math.round(dauer), takt - 5));
  let fmt = null;
  try { fmt = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" }); } catch { fmt = null; }
  let erzwungen = null; // { start, k } – vom Dev-Werkzeug ausgelöst
  let zuletzt = "";

  // Millisekunden seit dem letzten Taktbeginn
  function seit(t) {
    if (takt === 7200 && fmt) {
      let h = 0, m = 0, s = 0;
      for (const p of fmt.formatToParts(new Date(t))) { if (p.type === "hour") h = +p.value % 24; else if (p.type === "minute") m = +p.value; else if (p.type === "second") s = +p.value; }
      return ((h % 2) * 3600 + m * 60 + s) * 1000 + (t % 1000);
    }
    return t % (takt * 1000);
  }

  function state(t = now()) {
    if (erzwungen) {
      const a = t - erzwungen.start;
      if (a >= 0 && a < dauer * 1000) return { t: "ev", id: Math.round(erzwungen.start / 1000), k: erzwungen.k, r: dauer * 1000 - a, n: takt * 1000 - seit(t), nk: erzwungen.k };
      erzwungen = null;
    }
    const a = seit(t), start = t - a, nr = Math.round(start / (takt * 1000));
    const k = ARTEN[((nr % 2) + 2) % 2], nk = ARTEN[(((nr + 1) % 2) + 2) % 2];
    return { t: "ev", id: Math.round(start / 1000), k, r: a < dauer * 1000 ? dauer * 1000 - a : 0, n: takt * 1000 - a, nk };
  }

  function alle(o) { for (const c of players.values()) if (c.ok && !c.dead) send(c, o); }

  // läuft im Takt der Welt mit: meldet Beginn und Ende an alle
  function tick() {
    const s = state(), key = s.id + ":" + (s.r > 0 ? 1 : 0);
    if (key === zuletzt) return;
    const erst = !zuletzt;
    zuletzt = key;
    if (!erst) alle(s);
  }

  function hello(c) { send(c, state()); }
  function msg(c) { const t = now(); if (t - (c.evT || 0) < 1000) return; c.evT = t; send(c, state()); }
  function force(k) { erzwungen = { start: now(), k: ARTEN.includes(k) ? k : "goblin" }; zuletzt = "x"; const s = state(); zuletzt = s.id + ":1"; alle(s); return s; }

  return { state, tick, hello, msg, force };
}
