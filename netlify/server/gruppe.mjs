// Chroniken von Eldoria – Verlies und Turm für Gruppen (Stufe B2, Teil 2b und 2c)
// Im Verlies und im Turm führt das Spiel des ersten Gruppenmitglieds die Gegner (so wie bisher im Alleinspiel).
// Der Server merkt sich je Gruppe, wer führt, und reicht die Nachrichten weiter:
// vom führenden Spiel an alle anderen, von den anderen an das führende Spiel.
// Meldet sich das führende Spiel einige Sekunden nicht (Fenster im Hintergrund, Verbindung weg),
// löst der Server das Verlies auf – dann übernimmt das Spiel eines anderen Mitglieds.

const STILL = 6000; // so lange darf das führende Spiel schweigen, wenn andere auf seinen Stand warten
const MAXG = 4; // führendes Spiel + 4 = eine volle Gruppe

export function createGroups({ players, send, now = Date.now }) {
  const I = new Map(); // Gruppenmarke + Ort (|v Verlies, |t Turm) -> { host, lv, guests, seen, pt, inn }
  let round = 0;

  // kurz getrennte Spieler zählen weiter mit – sie kommen meist gleich zurück
  const ok = (c, x) => !!c && c.vis && c.d.pt === x.pt && c.d.in === x.inn;
  const solo = (id) => { const g = players.get(id); if (g) { g.inst = ""; send(g, { t: "i", r: "s" }); } };

  function end(K, x, tellHost) {
    I.delete(K);
    for (const id of x.guests) solo(id);
    const h = players.get(x.host);
    if (h) { h.inst = ""; if (tellHost) send(h, { t: "i", r: "s" }); }
  }

  function leave(c, tell) {
    const K = c.inst, x = K && I.get(K);
    c.inst = "";
    if (!x) return;
    if (x.host === c.id) end(K, x, !!tell);
    else if (x.guests.delete(c.id)) {
      if (tell) send(c, { t: "i", r: "s" });
      const h = players.get(x.host);
      if (h) send(h, { t: "i", q: c.id });
    }
  }

  function msg(c, m) {
    if (m.t === "il") { leave(c, false); return; }
    if (m.t === "ij") {
      const pt = c.d.pt, inn = m.tw ? 2 : 1, K = pt + (m.tw ? "|t" : "|v");
      if (typeof pt !== "string" || !pt || m.k !== pt || c.d.in !== inn || !c.vis) return;
      if (c.inst && c.inst !== K) leave(c, false);
      let x = I.get(K);
      if (x && !ok(players.get(x.host), x)) { end(K, x, true); x = null; }
      if (!x) {
        if (I.size >= 200) return;
        const lv = Number.isInteger(m.lv) && m.lv >= 0 && m.lv <= 999 ? m.lv : 0;
        I.set(K, { host: c.id, lv, guests: new Set(), seen: now(), pt, inn });
        c.inst = K;
        send(c, { t: "i", r: "h", g: [] });
      } else if (x.host === c.id) {
        x.seen = now();
        send(c, { t: "i", r: "h", g: [...x.guests] });
      } else {
        if (!x.guests.size) x.seen = now();
        if (!x.guests.has(c.id) && x.guests.size >= MAXG) { send(c, { t: "i", r: "v" }); return; }
        x.guests.add(c.id); c.inst = K;
        send(c, { t: "i", r: "g", host: x.host, lv: x.lv });
        // auch bei erneutem Anmelden: das führende Spiel schickt dann den ganzen Stand noch einmal
        const h = players.get(x.host);
        if (h) send(h, { t: "i", j: c.id });
      }
      return;
    }
    if (m.t !== "ig" || !c.inst || !m.d || typeof m.d !== "object" || Array.isArray(m.d)) return;
    const x = I.get(c.inst);
    if (!x || c.d.pt !== x.pt) return;
    if (x.host === c.id) {
      x.seen = now();
      for (const id of x.guests) { const g = players.get(id); if (g) send(g, { t: "i", d: m.d }); }
    } else if (x.guests.has(c.id)) {
      const h = players.get(x.host);
      if (h) send(h, { t: "i", f: c.id, d: m.d });
    }
  }

  function tick() {
    if (++round % 8) return;
    const t = now();
    for (const [K, x] of I) {
      const h = players.get(x.host);
      if (!ok(h, x) || (x.guests.size && t - x.seen > STILL)) { end(K, x, true); continue; }
      for (const id of [...x.guests]) {
        const g = players.get(id);
        if (ok(g, x)) continue;
        if (g) leave(g, true); else { x.guests.delete(id); send(h, { t: "i", q: id }); }
      }
    }
  }

  return { msg, tick, leave: (c) => leave(c, false), count: () => I.size };
}
