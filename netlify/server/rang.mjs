// Chroniken von Eldoria – Ranglisten
// Jeder Held meldet seine Bestleistungen; der Server führt je Liste die besten Einträge und merkt sie sich dauerhaft.
//
// Listen:  turm    – höchste Ebene im Endlos-Turm (mehr ist besser)
//          verlies – höchste Verlies-Stufe in der Zeit; bei Gleichstand zählt die kürzere Zeit
//          beruf   – Summe aller Berufsstufen
//
// Vom Spiel:  { t:'rg', a:'s', b:{ turm:12, verlies:[3,512.4], beruf:340 } }   Bestleistungen melden
//             { t:'rg', a:'l' }                                                Listen holen
// Zum Spiel:  { t:'rg', l:{ turm:[[name,klasse,stufe,wert,zeit],…], … }, me:{ turm:[platz,wert,zeit], … }, n:{ turm:anzahl, … } }
//
// Die Werte kommen aus dem Spiel und werden hier nur auf Plausibilität geprüft (das Spiel selbst läuft beim Spieler).
// Ob ein Spiel mit offenem Dev-Werkzeug meldet, entscheidet das Spiel (dort ist es abgeschaltet, solange man es nicht einschaltet).

const LISTEN = { turm: 9999, verlies: 999, beruf: 1200 };
const NAMEN = Object.keys(LISTEN);
const MAXE = 500;   // Einträge je Liste
const TOP = 20;     // so viele gehen ans Spiel
const KLASSEN = new Set(["krieger", "ritter", "priesterin", "magier", "assassine"]);
const int = (v, lo, hi) => (Number.isFinite(v) && Math.floor(v) === v && v >= lo && v <= hi ? v : null);
const text = (v) => (typeof v === "string" ? v.replace(/[<>&"'`\u0000-\u001f]/g, "").trim().slice(0, 16) : "");

// besser(a, b): steht Eintrag a vor b?
const besser = (a, b) => a.v !== b.v ? a.v > b.v : a.x !== b.x ? (a.x || 1e9) < (b.x || 1e9) : a.t < b.t;

export function createRanks({ players, send, store, now = Date.now } = {}) {
  const L = {}; // Liste -> Map(Schlüssel -> Eintrag {k,n,ck,lv,v,x,t})
  for (const b of NAMEN) L[b] = new Map();
  let plan = null, schreibt = false, nochmal = false, geladen = false;

  const sortiert = (b) => [...L[b].values()].sort((p, q) => (besser(p, q) ? -1 : 1));
  function stutze(b) {
    if (L[b].size <= MAXE) return;
    for (const e of sortiert(b).slice(MAXE)) L[b].delete(e.k);
  }

  function bild() {
    const o = { v: 1, b: {} };
    for (const b of NAMEN) o.b[b] = sortiert(b).map((e) => [e.k, e.n, e.ck, e.lv, e.v, e.x, e.t]);
    return o;
  }
  async function sichern() {
    if (!store) return true;
    if (schreibt) { nochmal = true; return true; }
    schreibt = true;
    try { await store.setJSON("rang", bild()); return true; } catch { return false; } finally {
      schreibt = false;
      if (nochmal) { nochmal = false; merke(); }
    }
  }
  function merke() {
    if (!store || plan) return;
    plan = setTimeout(() => { plan = null; sichern(); }, 20000);
    if (plan && typeof plan.unref === "function") plan.unref();
  }
  function flush() { if (plan) { clearTimeout(plan); plan = null; } return sichern(); }

  const lade = !store ? Promise.resolve() : Promise.resolve().then(() => store.get("rang")).then((o) => {
    if (!o || !o.b || typeof o.b !== "object") return;
    for (const b of NAMEN) {
      if (!Array.isArray(o.b[b])) continue;
      for (const a of o.b[b].slice(0, MAXE)) {
        if (!Array.isArray(a) || typeof a[0] !== "string" || !a[0] || a[0].length > 120) continue;
        const v = int(a[4], 1, LISTEN[b]); if (v === null) continue;
        const e = { k: a[0], n: text(a[1]) || "?", ck: KLASSEN.has(a[2]) ? a[2] : "krieger", lv: int(a[3], 1, 99) || 1, v, x: Number.isFinite(a[5]) && a[5] > 0 ? a[5] : 0, t: Number.isFinite(a[6]) ? a[6] : 0 };
        if (!L[b].has(e.k)) L[b].set(e.k, e);
      }
    }
  }, () => {}).then(() => { geladen = true; });

  const schluessel = (c) => (c.acct ? c.acct + "|" + text(c.d && c.d.n) : "");

  function melden(c, q) {
    if (!q || typeof q !== "object") return false;
    const k = schluessel(c), n = text(c.d && c.d.n);
    if (!k || !n) return false;
    const t = now();
    if (t - (c.rgS || 0) < 5000) return false;
    c.rgS = t;
    let neu = false;
    for (const b of NAMEN) {
      let v = q[b], x = 0;
      if (Array.isArray(v)) { x = Number.isFinite(v[1]) && v[1] >= 30 && v[1] <= 7200 ? Math.round(v[1] * 10) / 10 : 0; v = v[0]; }
      v = int(v, 1, LISTEN[b]);
      if (v === null) continue;
      if (b === "verlies" && !x) continue;
      const e = { k, n, ck: KLASSEN.has(c.d.ck) ? c.d.ck : "krieger", lv: int(c.d.lv, 1, 99) || 1, v, x, t };
      const alt = L[b].get(k);
      if (alt && !besser(e, alt)) { if (alt.lv !== e.lv || alt.ck !== e.ck) { alt.lv = e.lv; alt.ck = e.ck; neu = true; } continue; }
      L[b].set(k, e); stutze(b); neu = true;
    }
    if (neu) merke();
    return neu;
  }

  function listen(c) {
    const t = now();
    if (t - (c.rgL || 0) < 1500) return;
    c.rgL = t;
    const k = schluessel(c), l = {}, me = {}, n = {};
    for (const b of NAMEN) {
      const s = sortiert(b);
      l[b] = s.slice(0, TOP).map((e) => [e.n, e.ck, e.lv, e.v, e.x]);
      n[b] = s.length;
      const i = k ? s.findIndex((e) => e.k === k) : -1;
      if (i >= 0) me[b] = [i + 1, s[i].v, s[i].x];
    }
    send(c, { t: "rg", l, me, n });
  }

  function msg(c, m) {
    if (!geladen) { lade.then(() => { if (players.get(c.id) === c) msg(c, m); }); return; }
    if (m.a === "s") melden(c, m.b);
    else if (m.a === "l") listen(c);
  }

  const count = () => { let s = 0; for (const b of NAMEN) s += L[b].size; return s; };
  function reset() { for (const b of NAMEN) L[b].clear(); merke(); }

  return { msg, count, flush, reset, bereit: () => lade };
}
