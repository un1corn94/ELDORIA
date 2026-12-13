// Chroniken von Eldoria – Shop mit eigener Währung (Sternsplitter)
// Der Kontostand gehört zum Konto und liegt nur hier auf dem Server. Verdient wird mit dem, was der Server selbst sieht:
// aktive Minuten in der gemeinsamen Welt, besiegte Monster der gemeinsamen Welt und Weltbosse.
// Alles, was den Stand ändert, läuft über „mit“ (ein Vorgang je Konto zur selben Zeit, immer auf dem frischen Kontosatz).

export const CAP = 150; // höchstens so viele Sternsplitter verdient man je Woche
export const ZIEL = { min: 20, mob: 50, boss: 2, woche: 300 }; // 20 aktive Minuten, 50 Monster, 2 Weltbosse am Tag; 300 Monster die Woche
export const LOHN = { min: 10, mob: 5, boss: 5, woche: 30, serie: 20 };
const TZ = "Europe/Zurich", SHIFT = 5 * 3600 * 1000; // der Shop-Tag wechselt um 5 Uhr früh
const EVENTS = new Set(["xmas"]);

// art: v = Vorrat (Verbrauchsgut), t = Titel, a = Lichtschein, s = Aussehen (Rüstung/Waffe), f = Flügel, p = Begleiter.
// lim = Käufe je Woche. ev = nur während dieses Events zu kaufen.
export const KATALOG = {
  trank: { p: 40, art: "v", lim: 5 },
  gross: { p: 120, art: "v", lim: 2 },
  banner: { p: 60, art: "v", lim: 3 },
  wuerfel: { p: 25, art: "v", lim: 10 }, // Schicksalswürfel (Zusatzwerte neu würfeln, bisher nur die Testfassung)
  siegel: { p: 60, art: "v", lim: 2 }, // Siegelstein (hält beim Würfeln einen Wert fest)
  shsammler: { p: 150, art: "t" },
  shwanderer: { p: 150, art: "t" },
  shnacht: { p: 150, art: "t" },
  shherz: { p: 150, art: "t" },
  shherbst: { p: 250, art: "a" },
  shfunken: { p: 250, art: "a" },
  shnebel: { p: 250, art: "a" },
  shwichtel: { p: 150, art: "t", ev: "xmas" },
  shschnee: { p: 250, art: "a", ev: "xmas" },
  shxmasr: { p: 500, art: "s", ev: "xmas" },
  shxmasw: { p: 500, art: "s", ev: "xmas" },
  shsternr: { p: 500, art: "s" },
  shschattenr: { p: 500, art: "s" },
  shsternw: { p: 500, art: "s" },
  shwstern: { p: 500, art: "f" },
  shwfee: { p: 500, art: "f" },
  shwdrache: { p: 500, art: "f" },
  shpfuchs: { p: 800, art: "p" },
  shpdrache: { p: 800, art: "p" },
  shpschleim: { p: 800, art: "p" },
  shpschnee: { p: 600, art: "p", ev: "xmas" },
};
// Farbsätze der Aussehen (im Aussehen-Text der Spieler) -> welches Aussehen man dafür besitzen muss
const SKINPAL = { 20: "shxmasr", 21: "shxmasw", 22: "shsternr", 23: "shschattenr", 24: "shsternw" };

const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const utc = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
let fmt = null;
export function tag(t) {
  try {
    fmt = fmt || new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
    const s = fmt.format(new Date(t - SHIFT));
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  } catch { /* ohne Zeitzonen-Daten: feste Stunde */ }
  return iso(t - SHIFT + 3600000);
}
export const gestern = (d) => iso(utc(d) - 86400000);
export const woche = (d) => { const u = utc(d); return iso(u - ((new Date(u).getUTCDay() + 6) % 7) * 86400000); };

const int = (v, a, b) => (Number.isFinite(+v) ? Math.max(a, Math.min(b, Math.round(+v))) : a);
const day = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");

// Kontosatz in feste Form bringen (auch ein leerer oder alter Satz)
export function norm(x) {
  x = x && typeof x === "object" ? x : {};
  const sh = {
    s: int(x.s, 0, 1e9), tag: day(x.tag), min: int(x.min, 0, 9999), minOk: x.minOk ? 1 : 0, mob: int(x.mob, 0, 1e6), mobOk: x.mobOk ? 1 : 0, boss: int(x.boss, 0, 99),
    serie: int(x.serie, 0, 9999), st: day(x.st), wo: day(x.wo), wv: int(x.wv, 0, 1e6), wm: int(x.wm, 0, 1e7), wmOk: x.wmOk ? 1 : 0, kf: {}, vor: {}, bes: [],
  };
  for (const id in KATALOG) {
    const k = KATALOG[id];
    if (k.art === "v") { if (x.kf && x.kf[id] > 0) sh.kf[id] = int(x.kf[id], 0, 999); if (x.vor && x.vor[id] > 0) sh.vor[id] = int(x.vor[id], 0, 9999); }
    else if (Array.isArray(x.bes) && x.bes.includes(id)) sh.bes.push(id);
  }
  return sh;
}

// Tages- und Wochenwechsel
export function roll(sh, t) {
  const d = tag(t), w = woche(d);
  if (sh.tag !== d) {
    if (sh.st !== d && sh.st !== gestern(d)) sh.serie = 0;
    sh.tag = d; sh.min = 0; sh.minOk = 0; sh.mob = 0; sh.mobOk = 0; sh.boss = 0;
  }
  if (sh.wo !== w) { sh.wo = w; sh.wv = 0; sh.wm = 0; sh.wmOk = 0; sh.kf = {}; }
}

function earn(sh, n) { const g = Math.max(0, Math.min(n, CAP - sh.wv)); sh.s += g; sh.wv += g; return g; }

// Fortschritt verbuchen; gibt zurück, was dabei verdient wurde: [[Grund, Sternsplitter], ...]
export function apply(sh, d, t) {
  roll(sh, t);
  const out = [];
  if (d.min > 0) {
    sh.min = Math.min(9999, sh.min + d.min);
    if (!sh.minOk && sh.min >= ZIEL.min) {
      sh.minOk = 1; out.push(["min", earn(sh, LOHN.min)]);
      sh.serie = sh.st === gestern(sh.tag) ? sh.serie + 1 : 1; sh.st = sh.tag;
      if (sh.serie % 7 === 0) out.push(["serie", earn(sh, LOHN.serie)]);
    }
  }
  if (d.mob > 0) {
    sh.mob += d.mob; sh.wm += d.mob;
    if (!sh.mobOk && sh.mob >= ZIEL.mob) { sh.mobOk = 1; out.push(["mob", earn(sh, LOHN.mob)]); }
    if (!sh.wmOk && sh.wm >= ZIEL.woche) { sh.wmOk = 1; out.push(["woche", earn(sh, LOHN.woche)]); }
  }
  for (let i = 0; i < (d.boss | 0); i++) if (sh.boss < ZIEL.boss) { sh.boss++; out.push(["boss", earn(sh, LOHN.boss)]); }
  return out;
}

export function createShop({ players, send, mit, store, now = Date.now, minute = 60000 }) {
  const EV = new Set();
  let round = 0, loaded = false;
  const preise = {};
  for (const id in KATALOG) { const k = KATALOG[id]; preise[id] = [k.p, k.lim || 0, k.ev || ""]; }

  // aktive Events liegen im Speicher, damit sie einen Neustart überstehen
  function load() {
    if (loaded || !store) return;
    loaded = true;
    Promise.resolve().then(() => store.get("shop/events")).then((a) => {
      if (!Array.isArray(a)) return;
      let neu = false;
      for (const e of a) if (EVENTS.has(e) && !EV.has(e)) { EV.add(e); neu = true; }
      if (neu) for (const c of players.values()) if (c.shop) push(c);
    }, () => { loaded = false; });
  }

  const view = (sh) => ({
    s: sh.s, min: sh.min, minOk: sh.minOk, mob: sh.mob, mobOk: sh.mobOk, boss: sh.boss, serie: sh.serie, wv: sh.wv, wm: sh.wm, wmOk: sh.wmOk,
    kf: sh.kf, vor: sh.vor, bes: sh.bes, ev: [...EV], cap: CAP, ziel: ZIEL, lohn: LOHN, kat: preise,
  });
  function push(c, mehr) {
    if (!c.shop) return;
    roll(c.shop, now());
    const d = c.sd || { min: 0, mob: 0 }, st = view(c.shop);
    // noch nicht verbuchter Fortschritt zählt in der Anzeige schon mit
    st.min = Math.min(9999, st.min + d.min); st.mob += d.mob; st.wm += d.mob;
    send(c, Object.assign({ t: "sh", st }, mehr || null));
  }

  // ein Vorgang auf dem frischen Kontosatz; danach kennen alle Verbindungen des Kontos den neuen Stand
  async function work(acct, fn) {
    const r = await mit(acct, (rec) => { const sh = norm(rec.shop); const out = fn(sh); rec.shop = sh; return [sh, out]; });
    if (!r) return null;
    for (const q of players.values()) if (q.acct === acct) q.shop = r[0];
    return r[1];
  }

  // alt = dieselbe Sitzung hat neu verbunden: ihr noch nicht verbuchter Fortschritt geht mit
  function enter(c, raw, alt) {
    load();
    c.shop = norm(raw); c.sd = { min: 0, mob: 0, boss: 0 }; c.mt = now(); c.fl = now(); c.act = 0; c.busy = false; c.again = false;
    if (alt && alt.sd && alt.acct === c.acct) { c.sd = alt.sd; alt.sd = { min: 0, mob: 0, boss: 0 }; c.mt = alt.mt; c.act = alt.act; }
    push(c);
  }
  function aktiv(c) { if (c.shop) c.act = now(); }

  const due = (c) => {
    const sh = c.shop, d = c.sd;
    return d.boss > 0 || (!sh.minOk && sh.min + d.min >= ZIEL.min) || (!sh.mobOk && sh.mob + d.mob >= ZIEL.mob) || (!sh.wmOk && sh.wm + d.mob >= ZIEL.woche);
  };

  async function flush(c) {
    if (!c.shop || !c.acct || !mit) return;
    if (c.busy) { c.again = true; return; }
    const d = c.sd;
    if (!d.min && !d.mob && !d.boss) return;
    c.sd = { min: 0, mob: 0, boss: 0 }; c.busy = true; c.fl = now();
    try {
      const out = await work(c.acct, (sh) => apply(sh, d, now()));
      if (out === null) return;
      const plus = out.filter((g) => g[1] > 0), voll = out.some((g) => g[1] === 0);
      if (plus.length || voll) push(c, { plus, voll: voll ? 1 : 0 });
    } catch {
      c.sd.min += d.min; c.sd.mob += d.mob; c.sd.boss += d.boss; // beim nächsten Mal noch einmal versuchen
    } finally {
      c.busy = false;
      if (c.again) { c.again = false; flush(c); }
    }
  }

  // ein Monster der gemeinsamen Welt ist gefallen / ein Weltboss ist gefallen: wer mitgekämpft hat, bekommt es angerechnet
  function kill(ids) {
    for (const id of ids) { const c = players.get(id); if (!c || !c.shop) continue; c.sd.mob++; c.act = now(); if (due(c)) flush(c); }
  }
  function boss(ids) {
    for (const id of ids) { const c = players.get(id); if (!c || !c.shop) continue; c.sd.boss++; c.act = now(); flush(c); }
  }

  function tick() {
    if (++round % 4) return; // etwa zweimal je Sekunde
    const t = now();
    for (const c of players.values()) {
      if (!c.shop || !c.vis || c.dead) continue;
      if (t - c.mt >= minute) {
        if (c.act >= c.mt) c.sd.min++; // in dieser Minute bewegt oder gekämpft
        c.mt = t - c.mt >= 2 * minute ? t : c.mt + minute;
        if (due(c)) flush(c);
      }
      if (t - c.fl > 5 * minute) flush(c);
    }
  }

  function leave(c) { if (c.shop) flush(c); }

  function kauf(sh, id) {
    const k = Object.prototype.hasOwnProperty.call(KATALOG, id) ? KATALOG[id] : null;
    if (!k) return "unbekannt";
    roll(sh, now());
    if (k.ev && !EV.has(k.ev)) return "event";
    if (k.art !== "v" && sh.bes.includes(id)) return "hast";
    if (k.lim && (sh.kf[id] | 0) >= k.lim) return "limit";
    if (sh.s < k.p) return "arm";
    sh.s -= k.p;
    if (k.art === "v") { sh.vor[id] = (sh.vor[id] | 0) + 1; sh.kf[id] = (sh.kf[id] | 0) + 1; } else sh.bes.push(id);
    return "";
  }

  async function msg(c, m) {
    if (!c.shop || !c.acct || !mit) { send(c, { t: "sh", err: "konto" }); return; }
    const a = m.a, id = typeof m.id === "string" ? m.id.slice(0, 16) : "";
    if (a === "st") { push(c); return; }
    if (a !== "kauf" && a !== "nimm") return;
    // dasselbe zweimal im selben Augenblick (Doppelklick) zählt nur einmal; kaufen und gleich benutzen ist erlaubt
    const tk = a === "kauf" ? "kaufT" : "nimmT";
    if (c[tk] && now() - c[tk] < 250) { send(c, { t: "sh", err: "schnell" }); return; }
    c[tk] = now();
    try {
      if (a === "kauf") {
        const err = await work(c.acct, (sh) => kauf(sh, id));
        if (err === null) return;
        push(c, err ? { err, id } : { ok: "kauf", id });
      } else if (a === "nimm") {
        const err = await work(c.acct, (sh) => {
          if (!KATALOG[id] || KATALOG[id].art !== "v" || !Object.prototype.hasOwnProperty.call(KATALOG, id)) return "unbekannt";
          if (!(sh.vor[id] > 0)) return "leer";
          sh.vor[id]--; if (!sh.vor[id]) delete sh.vor[id];
          return "";
        });
        if (err === null) return;
        push(c, err ? { err, id } : { use: id });
      }
    } catch {
      send(c, { t: "sh", err: "speicher" });
    }
  }

  // Dev-Werkzeug: Sternsplitter geben oder nehmen (ohne Wochengrenze), Event ein- und ausschalten
  async function geben(c, n, von) {
    if (!c.shop || !c.acct || !mit) return false;
    n = int(n, -1e6, 1e6);
    await work(c.acct, (sh) => { sh.s = Math.max(0, Math.min(1e9, sh.s + n)); });
    push(c, { plus: [["dev", n]], von });
    return true;
  }
  function event(id, on) {
    if (!EVENTS.has(id)) return false;
    if (on) EV.add(id); else EV.delete(id);
    loaded = true;
    if (store) Promise.resolve().then(() => store.setJSON("shop/events", [...EV])).catch(() => {});
    for (const c of players.values()) if (c.shop) push(c);
    return true;
  }

  // Titel, Lichtscheine und Aussehen aus dem Shop zeigt der Server anderen nur, wenn das Konto sie besitzt
  const hat = (c, id) => !!c.shop && c.shop.bes.includes(id);
  function look(c, v) {
    return v.replace(/\.(\d+)\./g, (all, p) => (+p >= 20 && !(SKINPAL[p] && hat(c, SKINPAL[p])) ? ".0." : all));
  }

  return { enter, leave, tick, msg, kill, boss, geben, event, hat, look, flush, aktiv, events: () => [...EV] };
}
