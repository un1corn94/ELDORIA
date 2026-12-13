// Chroniken von Eldoria – Handel zwischen zwei Spielern (Gold und Gegenstände, keine Materialien)
// Die Gegenstände liegen in den Spielen selbst. Der Server führt nur die Verhandlung: wer mit wem handelt,
// wer was bietet und wer zugestimmt hat. Stimmen beide demselben Stand zu, fragt er beide Spiele, ob sie
// liefern können (prep) – und gibt erst dann beiden gleichzeitig das Zeichen zum Tauschen (do).
// Abgeschlossene Tausche merkt er sich kurz: wem die Leitung genau in diesem Augenblick wegbricht, der fragt
// nach dem Neuverbinden nach (war) und bekommt sein Zeichen dann noch.

const NAH = 500; // so nah müssen die beiden beieinander stehen
const MAXIT = 6; // Gegenstände je Seite
const MAXLEN = 900; // Zeichen je Gegenstand
const ASKT = 30000, PREPT = 6000, IDLE = 300000, FINT = 180000;

// dev(c): ist dieser Spieler als Dev angemeldet (nur wo der Server das erlaubt, siehe devHandel in welt.mjs)
export function createTrades({ players, send, together, tester = () => false, dev = () => false, now = Date.now }) {
  const T = new Map();
  const fin = new Map(); // gerade abgeschlossene Tausche: Kennung -> { t, m: { Spieler: Nachricht } }
  const start = now().toString(36);
  let seq = 0, round = 0, fertig = 0;

  const near = (a, b) => !!a && !!b && a.vis && b.vis && !a.dead && !b.dead && together(a, b) &&
    Math.hypot((a.d.x | 0) - (b.d.x | 0), (a.d.y | 0) - (b.d.y | 0)) <= NAH;

  function end(x, why, skip) {
    T.delete(x.id);
    for (const id of [x.a, x.b]) {
      const p = players.get(id);
      if (!p) continue;
      if (p.trade === x.id) p.trade = "";
      if (p !== skip) send(p, { t: "hd", e: "ab", why });
    }
  }

  function leave(c) {
    const x = c.trade && T.get(c.trade);
    c.trade = "";
    if (x) end(x, "weg", c);
  }

  // Dev und Tester untereinander dürfen auch 🧪 Test-Gegenstände tauschen (die Markierung bleibt am Gegenstand, er kommt so nicht zu anderen)
  const mitTst = (a, b) => (!!dev(a) && !!tester(b)) || (!!dev(b) && !!tester(a));

  // Angebot prüfen: Gold als ganze Zahl, höchstens MAXIT Gegenstände, keine Materialien
  function offer(m, tst) {
    const g = Number.isInteger(m.g) && m.g >= 0 && m.g <= 1e9 ? m.g : 0;
    const it = [];
    if (m.it != null) {
      if (!Array.isArray(m.it) || m.it.length > MAXIT) return null;
      for (const o of m.it) {
        if (!o || typeof o !== "object" || Array.isArray(o) || typeof o.type !== "string" || o.type === "mat" || (o.tst && !tst)) return null; // keine Materialien, keine Test-Gegenstände (ausser zwischen Dev und Tester)
        let s;
        try { s = JSON.stringify(o); } catch { return null; }
        if (s.length > MAXLEN) return null;
        it.push(o);
      }
    }
    return { g, it };
  }

  function msg(c, m) {
    const a = m.a;
    if (a === "ask") {
      const z = typeof m.to === "string" ? players.get(m.to) : null;
      if (c.trade) {
        const x0 = T.get(c.trade);
        // beide haben sich gleichzeitig gefragt: das zählt als Annahme
        if (x0 && x0.st === "ask" && x0.b === c.id && x0.a === m.to && z) {
          x0.st = "open"; x0.t = now();
          const tz = mitTst(c, z) ? 1 : 0;
          send(c, { t: "hd", e: "open", mit: z.id, tst: tz }); send(z, { t: "hd", e: "open", mit: c.id, tst: tz });
          return;
        }
        c.trade = ""; if (x0) end(x0, "neu", c);
      }
      if (!z || z === c || !near(c, z)) { send(c, { t: "hd", e: "ab", why: "fern" }); return; }
      // Helden mit Tester-Rechten handeln nur untereinander (und mit dem Dev): Gold und Erspieltes aus dem Tester-Menü sollen nicht zu den anderen wandern
      if (!!tester(c) !== !!tester(z) && !dev(c) && !dev(z)) { send(c, { t: "hd", e: "ab", why: "tester" }); return; }
      if (z.trade && T.has(z.trade)) { send(c, { t: "hd", e: "ab", why: "belegt" }); return; }
      if (T.size >= 500) { send(c, { t: "hd", e: "ab", why: "voll" }); return; }
      const x = { id: "h" + start + "-" + (++seq), a: c.id, b: z.id, st: "ask", v: 0, o: { [c.id]: { g: 0, it: [] }, [z.id]: { g: 0, it: [] } }, ok: {}, rdy: {}, t: now() };
      T.set(x.id, x); c.trade = z.trade = x.id;
      send(z, { t: "hd", e: "ask", von: c.id });
      send(c, { t: "hd", e: "wait", an: z.id });
      return;
    }
    if (a === "war") {
      // Nachfrage nach einem Tausch, dessen Ausgang das Spiel nicht mitbekommen hat
      if (typeof m.id !== "string" || T.has(m.id)) return; // läuft noch: die Antwort kommt von selbst
      const f = fin.get(m.id);
      send(c, f && f.m[c.id] ? f.m[c.id] : { t: "hd", e: "ab", why: "weg", id: m.id });
      return;
    }
    const x = c.trade && T.get(c.trade);
    if (!x) { c.trade = ""; if (a !== "ab" && a !== "nein") send(c, { t: "hd", e: "ab", why: "weg" }); return; }
    const z = players.get(x.a === c.id ? x.b : x.a);
    if (!z) { end(x, "weg", null); return; }
    if (a === "ab" || a === "nein") { end(x, a, null); return; }
    if (a === "ja") {
      if (x.st !== "ask" || x.b !== c.id) return;
      x.st = "open"; x.t = now();
      const tz = mitTst(c, z) ? 1 : 0;
      send(c, { t: "hd", e: "open", mit: z.id, tst: tz }); send(z, { t: "hd", e: "open", mit: c.id, tst: tz });
      return;
    }
    if (x.st === "ask") return;
    if (a === "bot") {
      if (x.st !== "open") return;
      const o = offer(m, mitTst(c, z));
      if (!o) { send(c, { t: "hd", e: "nein", why: "form", v: x.v }); return; }
      x.o[c.id] = o; x.v++; x.ok = {}; x.t = now();
      send(z, { t: "hd", e: "bot", v: x.v, g: o.g, it: o.it });
      send(c, { t: "hd", e: "v", v: x.v });
      return;
    }
    if (a === "ok") {
      if (x.st !== "open") return;
      if (!m.on) { delete x.ok[c.id]; send(z, { t: "hd", e: "ok", on: 0 }); return; }
      if (m.v !== x.v) { send(c, { t: "hd", e: "v", v: x.v, alt: 1 }); return; }
      x.ok[c.id] = 1; x.t = now();
      send(z, { t: "hd", e: "ok", on: 1 });
      if (x.ok[x.a] && x.ok[x.b]) {
        x.st = "prep"; x.rdy = {}; x.t = now();
        send(c, { t: "hd", e: "prep", v: x.v, id: x.id }); send(z, { t: "hd", e: "prep", v: x.v, id: x.id });
      }
      return;
    }
    if (a === "rdy") {
      if (x.st !== "prep" || m.v !== x.v) return;
      x.rdy[c.id] = 1;
      if (!(x.rdy[x.a] && x.rdy[x.b])) return;
      const A = players.get(x.a), B = players.get(x.b);
      if (!near(A, B)) { end(x, "fern", null); return; }
      T.delete(x.id); A.trade = B.trade = ""; fertig++;
      const mA = { t: "hd", e: "do", id: x.id, v: x.v, nimm: x.o[x.b] };
      const mB = { t: "hd", e: "do", id: x.id, v: x.v, nimm: x.o[x.a] };
      fin.set(x.id, { t: now(), m: { [x.a]: mA, [x.b]: mB } });
      send(A, mA); send(B, mB);
    }
  }

  function tick() {
    if (++round % 8) return;
    const t = now();
    for (const [id, f] of fin) if (t - f.t > FINT) fin.delete(id);
    for (const x of [...T.values()]) {
      const A = players.get(x.a), B = players.get(x.b);
      if (!A || !B || A.dead || B.dead) { end(x, "weg", null); continue; }
      if ((x.st === "ask" && t - x.t > ASKT) || (x.st === "prep" && t - x.t > PREPT) || (x.st === "open" && t - x.t > IDLE)) { end(x, "zeit", null); continue; }
      if (!near(A, B)) end(x, "fern", null);
    }
  }

  return { msg, tick, leave, count: () => T.size, done: () => fertig };
}
