// Chroniken von Eldoria – gemeinsame Welt (Stufe A)
// Hält für jede Verbindung den letzten Stand eines Spielers und verteilt Änderungen an die anderen.
// Kein Speicher auf Platte und keine Konten: Wer verbunden ist, ist in der Welt.
// Diese Datei kennt weder Netlify noch ein bestimmtes WebSocket-Paket – sie braucht nur
// ein Objekt mit send(text), close(code, grund) und readyState.

import { createHash } from "node:crypto";
import { createBosses } from "./boss.mjs";
import { createMobs } from "./mobs.mjs";
import { createGroups } from "./gruppe.mjs";
import { createTrades } from "./handel.mjs";
import { createShop } from "./shop.mjs";
import { createNodes } from "./knoten.mjs";
import { createRanks } from "./rang.mjs";
import { createEvents } from "./takt.mjs";

export const PROTO = 2;

const MAXP = 200; // Spieler gleichzeitig
const MAXIP = 12; // Verbindungen je Adresse
const MAXMSG = 6000; // Zeichen je Nachricht
const RATE = 40; // Nachrichten je Sekunde im Mittel
const NEAR = 2600; // bis zu diesem Abstand gibt es jede Bewegung sofort
const TICK = 120; // Millisekunden zwischen zwei Verteilrunden
const GRACE = 8000; // so lange bleibt ein Spieler nach Verbindungsabbruch stehen
const HELLO = 10000; // so lange darf die Begrüßung dauern
const PMAX = 5; // so viele Mitglieder hat eine Gruppe höchstens

// [kleinster Wert, größter Wert, 1 = ganze Zahl]
const NUM = {
  lv: [1, 99, 1], w: [0, 31, 1], x: [-1e6, 1e6, 1], y: [-1e6, 1e6, 1], f: [-10, 10, 0], hp: [0, 1, 0],
  al: [0, 1, 1], j: [0, 6, 0], a: [0, 1e9, 1], mt: [0, 9e15, 1], zi: [0, 9, 1], sp: [-1, 1, 1], in: [0, 2, 1], bn: [0, 1, 1],
};
const STR = { n: 16, ck: 12, wg: 16, m: 140, pt: 40, lo: 90, ti: 16, au: 16, pe: 16 };
// SLOW geht an alle, WLD an die eigene Gruppe in derselben Welt, FAST sofort an Spieler in der Nähe.
// Weiter weg: Gruppenmitglieder bekommen FAST etwa einmal je Sekunde, Fremde nur die Position etwa alle 4 Sekunden.
const SLOW = new Set(["n", "ck", "lv", "w", "zi", "pt", "sp", "m", "mt", "iv", "lo", "ti", "au", "wg", "al", "in", "bn", "pe"]);
const WLD = new Set(["ks", "gs"]);
const FASTK = ["x", "y", "f", "j", "a", "hp"];
const FAST = new Set(FASTK);

function clean(k, v) {
  if (v === null) return null;
  const n = NUM[k];
  if (n) {
    if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
    v = Math.min(n[1], Math.max(n[0], v));
    return n[2] ? Math.round(v) : Math.round(v * 100) / 100;
  }
  const s = STR[k];
  if (s) return typeof v === "string" ? v.slice(0, s) : undefined;
  if (k === "iv") {
    return Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && v[0].length <= 40 &&
      typeof v[1] === "number" && Number.isFinite(v[1]) ? [v[0], v[1]] : undefined;
  }
  if (WLD.has(k)) {
    if (!Array.isArray(v) || v.length > 12) return undefined;
    const out = [];
    for (const e of v) {
      if (!Array.isArray(e) || e.length > 6) return undefined;
      const r = [];
      for (const q of e) {
        if (q === null || (typeof q === "number" && Number.isFinite(q))) r.push(q);
        else if (typeof q === "string" && q.length <= 24) r.push(q);
        else return undefined;
      }
      out.push(r);
    }
    return out;
  }
  return undefined;
}

const same = (a, b) => a === b || (typeof a === "object" && typeof b === "object" && a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b));
const visible = (d) => typeof d.n === "string" && d.n.length > 0 && typeof d.ck === "string" && typeof d.w === "number";
const party = (a, b) => !!a.d.pt && a.d.pt === b.d.pt;
// Tester-Rechte gelten je Held: ein Dev-Geschenk am Konto mit dem Schlüssel "dvx" + Prüfwert des Heldennamens (das Spiel rechnet genauso)
export const tstId = (n) => { let h = 2166136261; const s = String(n || ""); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return "dvx" + (h >>> 0).toString(36); };
const istTester = (c) => !!c && !!c.gaben && c.gaben.has(tstId(c.d && c.d.n));
// "dieselbe Welt": im Verlies und im Turm (in = 1) sieht man nur die eigene Gruppe
// in: 0 = draussen, 1 = Verlies, 2 = Turm. Drinnen sieht man nur die eigene Gruppe am selben Ort.
const together = (a, b) => a.d.w === b.d.w && (!(a.d.in || b.d.in) || (party(a, b) && a.d.in === b.d.in));
const near = (a, b) => !(Math.abs((a.d.x || 0) - (b.d.x || 0)) > NEAR || Math.abs((a.d.y || 0) - (b.d.y || 0)) > NEAR);

// auth (wahlweise): Funktion, die zu einer Anmelde-Marke das Konto liefert { key, names } oder null.
// Ist sie gesetzt, kommt nur in die Welt, wer angemeldet ist, und nur mit einem Heldennamen seines Kontos.
// devHandel: ein angemeldeter Dev darf mit Helden mit Tester-Rechten handeln (nur der Testserver schaltet das ein)
export function createWorld({ auth, dev, gabe, mit, store, devHandel = false, bossRespawn = 120, shopMinute, knotenRespawn = 3600, ereignisTakt = 7200, ereignisDauer = 600 } = {}) {
  const P = new Map(); // Kennung -> Spieler
  const waiting = new Set(); // verbunden, aber noch ohne Begrüßung
  const started = Date.now();
  const stat = { out: 0, msgs: 0, joins: 0 };
  let timer = null, round = 0;

  const count = () => { let n = 0; for (const c of P.values()) if (c.vis && !c.dead) n++; return n; };
  let bosses = null, mobs = null, groups = null, trades = null, shop = null, knoten = null, rang = null, takt = null, lastTick = Date.now();

  function send(c, obj) {
    if (c.dead || c.closed) return;
    try {
      if (c.sock.readyState !== 1) return;
      if ((c.sock.bufferedAmount || 0) > 1 << 20) { kick(c, 4009, "stau"); return; }
      const s = JSON.stringify(obj);
      c.sock.send(s);
      stat.out += s.length; stat.msgs++;
    } catch { /* Verbindung ist weg – das Schließen meldet sich selbst */ }
  }

  function drop(c) {
    if (P.get(c.id) !== c) return;
    bosses.leave(c); mobs.leave(c); groups.leave(c); trades.leave(c); shop.leave(c); knoten.leave(c);
    P.delete(c.id);
    for (const q of P.values()) { if (c.vis) q.gone.push(c.id); q.need.delete(c.id); q.stale.delete(c.id); }
  }

  function onClose(c) {
    if (c.closed) return;
    c.closed = true;
    waiting.delete(c);
    if (!c.ok || P.get(c.id) !== c) return;
    if (c.bye || !c.vis) drop(c);
    else c.dead = Date.now(); // bleibt kurz stehen, falls dieselbe Sitzung gleich wiederkommt
  }

  function kick(c, code, why) {
    c.bye = true;
    try { c.sock.close(code, why); } catch { /* schon zu */ }
    onClose(c);
  }

  function strike(c, n) { c.bad += n; if (c.bad > 120) kick(c, 4008, "zu viel"); }

  function hello(c, m) {
    if (c.ok || c.asking) return;
    if (m.v !== PROTO) { send(c, { t: "x", why: "alt" }); kick(c, 4002, "alt"); return; }
    if (typeof m.s !== "string" || m.s.length < 16 || m.s.length > 64) { kick(c, 4003, "hi"); return; }
    if (!auth) { enter(c, m, null); return; }
    c.asking = true;
    Promise.resolve().then(() => auth(m.k)).then((u) => {
      if (c.closed) return;
      if (!u) { send(c, { t: "x", why: "konto" }); kick(c, 4010, "konto"); return; }
      enter(c, m, u);
    }, () => {
      if (!c.closed) { send(c, { t: "x", why: "speicher" }); kick(c, 4012, "speicher"); }
    });
  }

  function enter(c, m, u) {
    const id = createHash("sha256").update("eldoria-welt|" + m.s).digest("base64url").slice(0, 10);
    if (u) {
      c.acct = u.key; c.names = new Set(u.names); c.gaben = new Set(u.gaben || []);
      // ein Konto ist nur einmal in der Welt: eine ältere Verbindung von einem anderen Gerät oder Tab muss gehen
      for (const q of [...P.values()]) {
        if (q.acct !== c.acct || q.id === id) continue;
        if (q.dead) drop(q);
        else { send(q, { t: "x", why: "doppelt" }); kick(q, 4011, "doppelt"); }
      }
    }
    let old = P.get(id);
    if (old && old.acct !== c.acct) { if (old.dead) drop(old); else kick(old, 4001, "ersetzt"); old = null; } // gleiche Sitzung, anderes Konto: nichts übernehmen
    if (old) {
      // dieselbe Sitzung verbindet neu: Stand übernehmen, alte Leitung schließen
      if (old.trade) trades.leave(old); // ein laufender Handel endet beim Neuverbinden
      c.d = old.d; c.vis = old.vis; c.ch = old.ch; c.chat = old.chat; c.boss = old.boss; c.mob = old.mob; c.inst = old.inst; c.kn = old.kn || ""; c.knT = old.knT || 0;
      const live = !old.closed;
      old.closed = true;
      if (live) { try { old.sock.close(4001, "ersetzt"); } catch { /* schon zu */ } }
    } else {
      if (P.size >= MAXP) { send(c, { t: "x", why: "voll" }); kick(c, 4004, "voll"); return; }
      if (c.ip) {
        let n = 0;
        for (const q of P.values()) if (q.ip === c.ip && !q.dead) n++;
        if (n >= MAXIP) { send(c, { t: "x", why: "ip" }); kick(c, 4005, "ip"); return; }
      }
    }
    waiting.delete(c);
    c.id = id; c.ok = true; c.fresh = true;
    P.set(id, c);
    stat.joins++;
    send(c, c.acct ? { t: "h", id, n: count(), v: PROTO, gaben: [...c.gaben] } : { t: "h", id, n: count(), v: PROTO });
    takt.hello(c);
    if (c.acct && mit) shop.enter(c, u.shop, old);
  }

  function presence(c, d, t) {
    const wOld = c.d.w, ptOld = c.d.pt, inOld = c.d.in;
    let noChat = false;
    if (d.mt && d.mt !== c.d.mt) { if (t - c.chat < 600) noChat = true; else c.chat = t; }
    for (const k in d) {
      if (!SLOW.has(k) && !WLD.has(k) && !FAST.has(k)) continue;
      if (noChat && (k === "m" || k === "mt")) continue;
      let v = clean(k, d[k]);
      if (v === undefined) continue;
      if (k === "n" && c.names && v !== null && !c.names.has(v)) {
        if (!c.warned) { c.warned = true; send(c, { t: "x", why: "name" }); }
        continue;
      }
      // Dev-Titel und Dev-Lichtscheine (Schlüssel mit "dv") zeigt nur, wem sie über das Dev-Werkzeug verliehen wurden
      if ((k === "ti" || k === "au") && typeof v === "string" && v.startsWith("dv") && !c.gaben.has(v)) continue;
      // Titel, Lichtscheine und Aussehen aus dem Shop (Schlüssel mit "sh") nur, wenn das Konto sie besitzt
      if ((k === "ti" || k === "au" || k === "wg" || k === "pe") && typeof v === "string" && v.startsWith("sh") && !shop.hat(c, v)) continue;
      if (k === "pe" && v && !(typeof v === "string" && v.startsWith("sh"))) continue; // Begleiter gibt es nur aus dem Shop
      if (k === "lo" && typeof v === "string") v = shop.look(c, v);
      if ((k === "x" || k === "y") && v !== c.d[k]) shop.aktiv(c); // bewegt sich: zählt als aktive Spielzeit
      if (k === "pt" && v && v !== c.d.pt) {
        // Gruppe voll: der Beitritt gilt nicht, das Spiel erfährt es und nimmt ihn zurück
        let n = 0;
        for (const q of P.values()) if (q !== c && q.vis && q.d.pt === v && !(c.acct && q.acct === c.acct)) n++;
        if (n >= PMAX) { send(c, { t: "gv", k: v }); continue; }
      }
      if (v === null) { if (k in c.d) { delete c.d[k]; c.ch.add(k); } }
      else if (!same(c.d[k], v)) { c.d[k] = v; c.ch.add(k); }
    }
    const vis = visible(c.d);
    if (vis && !c.vis) {
      c.vis = true; c.ch.clear();
      for (const q of P.values()) if (q !== c) { q.need.add(c.id); if (q.vis) c.need.add(q.id); }
    } else if (!vis && c.vis) {
      c.vis = false; c.ch.clear();
      for (const q of P.values()) if (q !== c) { q.gone.push(c.id); q.need.delete(c.id); q.stale.delete(c.id); }
    } else if (vis && (c.d.w !== wOld || c.d.pt !== ptOld || c.d.in !== inOld)) {
      // Welt oder Gruppe gewechselt: wer jetzt zusammengehört, bekommt den ganzen Stand des anderen
      for (const q of P.values()) {
        if (q === c) continue;
        q.need.add(c.id);
        if (q.vis && (together(q, c) || party(q, c))) c.need.add(q.id);
      }
    }
    if (!vis) c.ch.clear();
  }

  // Dev-Werkzeug für andere Spieler: nur mit dem Dev-Passwort (der Kontenteil prüft es und bremst Fehlversuche).
  // Der Server reicht die Anweisung an das Spiel des Zielspielers weiter; Dev-Titel vermerkt er vorher im Konto.
  function admin(c, m) {
    if (!dev) return;
    if (!c.isDev) {
      const r = dev(m.dev, c.ip);
      if (!r || !r.ok) { send(c, { t: "adm", err: r && r.warte ? "warte" : "dev", warte: (r && r.warte) || 0 }); return; }
      c.isDev = true;
    }
    if (m.q === "ich") { send(c, { t: "adm", ich: 1 }); return; } // nur anmelden (das Spiel des Devs schickt das beim Verbinden)
    const z = typeof m.to === "string" ? P.get(m.to) : null;
    if (!z || !z.vis || z.dead) { send(c, { t: "adm", err: "weg" }); return; }
    if (m.q === "tester") { send(c, { t: "adm", tst: [m.to, istTester(z) ? 1 : 0] }); return; }
    if (m.q === "wo") { send(c, { t: "adm", wo: [m.to, z.d.w | 0, z.d.x | 0, z.d.y | 0, z.d.in | 0] }); return; }
    const a = m.c;
    if (!Array.isArray(a) || !a.length || a.length > 8 || typeof a[0] !== "string" || a[0].length > 12) return;
    for (const q of a) if (!(q === null || (typeof q === "number" && Number.isFinite(q)) || (typeof q === "string" && q.length <= 24))) return;
    const von = String(c.d.n || "").slice(0, 16);
    // Sternsplitter geben oder nehmen und Events schalten erledigt der Server selbst
    if (a[0] === "stern") {
      Promise.resolve().then(() => shop.geben(z, a[1], von)).then((ok) => send(c, ok ? { t: "adm", ok: 1, to: m.to, c: a } : { t: "adm", err: "speicher" }), () => send(c, { t: "adm", err: "speicher" }));
      return;
    }
    if (a[0] === "knoten") { knoten.reset(); send(c, { t: "adm", ok: 1, to: m.to, c: a }); return; }
    if (a[0] === "ereignis") { takt.force(a[1]); send(c, { t: "adm", ok: 1, to: m.to, c: a }); return; }
    if (a[0] === "rangleer") { rang.reset(); send(c, { t: "adm", ok: 1, to: m.to, c: a }); return; }
    if (a[0] === "event") { send(c, shop.event(String(a[1]), !!a[2]) ? { t: "adm", ok: 1, to: m.to, c: a } : { t: "adm", err: "form" }); return; }
    const fwd = (ziel) => { send(ziel, { t: "adm", c: a, von }); send(c, { t: "adm", ok: 1, to: m.to, c: a }); };
    if (a[0] !== "gabe") { fwd(z); return; }
    const id = a[1], on = !!a[2];
    if (typeof id !== "string" || !/^dv[a-z0-9]{1,14}$/.test(id)) return;
    if (!gabe || !z.acct) { if (on) z.gaben.add(id); else z.gaben.delete(id); fwd(z); return; }
    Promise.resolve().then(() => gabe(z.acct, id, on)).then((g) => {
      const ziel = P.get(m.to);
      if (!g || !ziel || ziel.acct !== z.acct) { send(c, { t: "adm", err: "speicher" }); return; }
      ziel.gaben = new Set(g);
      fwd(ziel);
    }, () => send(c, { t: "adm", err: "speicher" }));
  }

  function onMsg(c, data) {
    if (c.closed) return;
    if (typeof data !== "string" || data.length > MAXMSG) { strike(c, 5); return; }
    const t = Date.now();
    c.tok = Math.min(RATE * 2, c.tok + ((t - c.tt) / 1000) * RATE); c.tt = t;
    if (c.tok < 1) { strike(c, 1); return; }
    c.tok -= 1;
    let m;
    try { m = JSON.parse(data); } catch { strike(c, 5); return; }
    if (!m || typeof m !== "object") { strike(c, 5); return; }
    if (m.t === "hi") { hello(c, m); return; }
    if (!c.ok) return;
    if (m.t === "p") { if (m.d && typeof m.d === "object" && !Array.isArray(m.d)) presence(c, m.d, t); }
    else if (m.t === "bj" || m.t === "bd" || m.t === "bl") { if (m.t === "bd") shop.aktiv(c); bosses.msg(c, m); }
    else if (m.t === "mj" || m.t === "ma") { if (m.t === "ma") shop.aktiv(c); mobs.msg(c, m); }
    else if (m.t === "ij" || m.t === "ig" || m.t === "il") groups.msg(c, m);
    else if (m.t === "kj" || m.t === "kn") { if (knoten.msg(c, m) === true) shop.aktiv(c); }
    else if (m.t === "rg") rang.msg(c, m);
    else if (m.t === "ev") takt.msg(c);
    else if (m.t === "hd") trades.msg(c, m);
    else if (m.t === "sh") shop.msg(c, m);
    else if (m.t === "adm") admin(c, m);
    else if (m.t === "k") send(c, { t: "k", n: count() });
    else if (m.t === "bye") kick(c, 1000, "bye");
  }

  function full(a, b) {
    const o = {}, tg = together(a, b), d = a.d;
    for (const k of SLOW) if (k in d) o[k] = d[k];
    if (tg && party(a, b)) for (const k of WLD) if (k in d) o[k] = d[k];
    if (tg || party(a, b)) for (const k of FASTK) if (k in d) o[k] = d[k];
    return o;
  }
  function fastAll(a) { const o = {}; for (const k of FASTK) if (k in a.d) o[k] = a.d[k]; return o; }

  function tick() {
    round++;
    const slot = round % 8 === 0, farSlot = round % 32 === 0, t = Date.now();
    if (slot) {
      for (const c of [...waiting]) if (t - c.born > HELLO) kick(c, 4003, "hi");
      for (const c of [...P.values()]) { if (c.dead && t - c.dead > GRACE) drop(c); c.bad = Math.max(0, c.bad - 3); }
      if (!P.size && !waiting.size) { clearInterval(timer); timer = null; return; }
    }
    { const dt = Math.min(0.5, (t - lastTick) / 1000); lastTick = t; bosses.tick(dt); mobs.tick(dt); groups.tick(); trades.tick(); shop.tick(); takt.tick(); }
    // 1. Was hat sich bei wem geändert?
    const changed = [];
    for (const c of P.values()) {
      if (!c.vis || !c.ch.size) continue;
      const e = { c, s: null, w: null, f: null };
      for (const k of c.ch) {
        const v = k in c.d ? c.d[k] : null;
        if (SLOW.has(k)) (e.s = e.s || {})[k] = v;
        else if (WLD.has(k)) (e.w = e.w || {})[k] = v;
        else (e.f = e.f || {})[k] = v;
      }
      c.ch.clear();
      changed.push(e);
    }
    // 2. Jeder Empfänger bekommt eine Nachricht mit allem, was ihn angeht
    for (const b of P.values()) {
      if (!b.ok || b.dead || b.closed) continue;
      const a = [];
      if (b.fresh) { for (const q of P.values()) if (q !== b && q.vis) b.need.add(q.id); }
      for (const id of b.need) { const q = P.get(id); if (q && q.vis && q !== b) { a.push([id, full(q, b)]); b.stale.delete(id); } }
      for (const e of changed) {
        const q = e.c;
        if (q === b || b.need.has(q.id)) continue;
        let o = null;
        if (e.s) o = { ...e.s };
        const tg = together(q, b);
        if (tg && e.w && party(q, b)) o = Object.assign(o || {}, e.w);
        if (e.f) {
          if (tg && near(q, b)) o = Object.assign(o || {}, b.stale.delete(q.id) ? fastAll(q) : e.f);
          else if (tg || party(q, b)) b.stale.set(q.id, 1);
        }
        if (o) a.push([q.id, o]);
      }
      b.need.clear();
      // stale: 1 = Position steht noch aus, 2 = Position ist geschickt, der Rest folgt, sobald der Spieler in die Nähe kommt
      if (slot && b.stale.size) {
        for (const [id, st] of b.stale) {
          const q = P.get(id);
          const tg = !!q && q.vis && together(q, b), pa = !!q && q.vis && party(q, b);
          if (!tg && !pa) b.stale.delete(id);
          else if (pa || near(q, b)) { a.push([id, fastAll(q)]); b.stale.delete(id); }
          else if (farSlot && st === 1) { a.push([id, { x: q.d.x, y: q.d.y }]); b.stale.set(id, 2); }
        }
      }
      if (a.length || b.gone.length || b.fresh) {
        const msg = { t: "s", a };
        if (b.gone.length) { msg.g = b.gone; b.gone = []; }
        if (b.fresh) { msg.r = 1; b.fresh = false; }
        send(b, msg);
      }
    }
  }

  shop = createShop({ players: P, send, mit, store, minute: shopMinute || 60000 });
  bosses = createBosses({ players: P, send, respawn: bossRespawn, onKill: (ids) => shop.boss(ids) });
  mobs = createMobs({ players: P, send, onKill: (ids) => shop.kill(ids) });
  groups = createGroups({ players: P, send });
  trades = createTrades({ players: P, send, together, tester: istTester, dev: devHandel ? (c) => !!c.isDev : () => false });
  knoten = createNodes({ players: P, send, store, respawn: knotenRespawn });
  rang = createRanks({ players: P, send, store });
  takt = createEvents({ players: P, send, takt: ereignisTakt, dauer: ereignisDauer });

  function join(sock, info = {}) {
    if (waiting.size >= 300) { try { sock.close(1013, "voll"); } catch { /* schon zu */ } return { message() {}, close() {} }; }
    const now = Date.now();
    const c = {
      sock, ip: String(info.ip || ""), id: "", d: {}, vis: false, ok: false, fresh: false, closed: false, bye: false, dead: 0,
      ch: new Set(), need: new Set(), stale: new Map(), gone: [], tok: RATE * 2, tt: now, bad: 0, chat: 0, born: now,
      acct: "", names: null, asking: false, warned: false, boss: "", mob: "", inst: "", trade: "", kn: "", knT: 0, gaben: new Set(), isDev: false,
    };
    waiting.add(c);
    if (!timer) timer = setInterval(tick, TICK);
    return { message: (data) => onMsg(c, data), close: () => onClose(c) };
  }

  function status() {
    const w = {};
    for (const c of P.values()) if (c.vis && !c.dead) w[c.d.w] = (w[c.d.w] || 0) + 1;
    return {
      ok: true, welt: "eldoria", v: PROTO, spieler: count(), verbindungen: P.size + waiting.size, welten: w,
      bosse: bosses.count(), monster: mobs.count(), verliese: groups.count(), handel: trades.done(), ereignisse: shop.events(), knoten: knoten.count(), rang: rang.count(), takt: (() => { const e = takt.state(); return { id: e.id, art: e.r > 0 ? e.k : null, rest: Math.round(e.r / 1000), naechstes: Math.round(e.n / 1000) }; })(), seit: new Date(started).toISOString(), gesendetKB: Math.round(stat.out / 1024), nachrichten: stat.msgs, beitritte: stat.joins,
    };
  }

  function stop() { if (timer) { clearInterval(timer); timer = null; } knoten.flush(); rang.flush(); }

  return { join, status, stop, tick };
}
