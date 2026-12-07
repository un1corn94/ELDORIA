// Chroniken von Eldoria – gemeinsame Erzadern und Kräuter (Berufe, Schritt 1)
// Wie bei den Monstern verteilt jedes Spiel die Sammelstellen einer Welt nach demselben Muster, deshalb hat jede
// Stelle überall dieselbe Nummer. Der Server merkt sich nur, welche abgebaut sind und wann sie wiederkommen.
// Wer zuerst fertig ist, bekommt die Stelle – für alle anderen ist sie dann weg, bis sie nachwächst.
//
// Schlüssel einer Liste: "<Welt>:<Prüfwert der Liste>". Spiele mit anderer Liste (andere Fassung) bekommen ihre eigene.
// Der Stand überlebt einen Neustart des Servers (Speicher "knoten"), sonst wäre nach jeder neuen Fassung alles wieder da.

const KEY_RE = /^\d{1,2}:[a-z0-9]{1,16}$/;
const NAH = 320; // so nah muss der Spieler an der Stelle stehen
const MAXS = 64; // höchstens so viele Listen
const okId = (v) => Number.isInteger(v) && v >= 0 && v < 4000;
const fin = (v) => typeof v === "number" && Number.isFinite(v);

export function createNodes({ players, send, store, respawn = 3600, now = Date.now, rand = Math.random } = {}) {
  const S = new Map(); // Schlüssel -> { key, w, subs, weg: Nummer -> Zeitpunkt der Wiederkehr, pos: Nummer -> [x, y] }
  let geladen = !store, plan = null, schreibt = false, nochmal = false;

  const rest = (at, t) => Math.max(1, Math.ceil((at - t) / 1000));
  const shard = (key) => {
    let sh = S.get(key);
    if (sh) return sh;
    if (S.size >= MAXS) { for (const [k, q] of S) if (!q.subs.size && !q.weg.size) S.delete(k); }
    if (S.size >= MAXS) return null;
    sh = { key, w: +key.split(":")[0], subs: new Set(), weg: new Map(), pos: new Map() };
    S.set(key, sh);
    return sh;
  };
  const putz = (sh, t) => { for (const [id, at] of sh.weg) if (at <= t) sh.weg.delete(id); };
  const liste = (sh, t) => { putz(sh, t); const x = []; for (const [id, at] of sh.weg) x.push([id, rest(at, t)]); return x; };

  // --- Speichern: kurz nach jeder Änderung, damit auch nach dem letzten Spieler nichts verloren geht
  function bild(t) {
    const s = [];
    for (const sh of S.values()) { putz(sh, t); if (sh.weg.size) s.push([sh.key, [...sh.weg].map(([id, at]) => [id, Math.round(at)])]); }
    return { v: 1, s };
  }
  async function sichern() {
    if (!store) return true;
    if (schreibt) { nochmal = true; return true; }
    schreibt = true;
    try { await store.setJSON("knoten", bild(now())); return true; } catch { return false; } finally {
      schreibt = false;
      if (nochmal) { nochmal = false; merke(); }
    }
  }
  function merke() {
    if (!store || plan) return;
    plan = setTimeout(() => { plan = null; sichern(); }, 15000);
    if (plan && typeof plan.unref === "function") plan.unref();
  }
  function flush() { if (plan) { clearTimeout(plan); plan = null; } return sichern(); }

  const lade = !store ? Promise.resolve() : Promise.resolve().then(() => store.get("knoten")).then((o) => {
    const t = now();
    if (o && Array.isArray(o.s)) for (const e of o.s.slice(0, MAXS)) {
      if (!Array.isArray(e) || typeof e[0] !== "string" || !KEY_RE.test(e[0]) || !Array.isArray(e[1])) continue;
      const sh = shard(e[0]);
      if (!sh) break;
      for (const q of e[1].slice(0, 4000)) if (Array.isArray(q) && okId(q[0]) && fin(q[1]) && q[1] > t && !sh.weg.has(q[0])) sh.weg.set(q[0], Math.min(q[1], t + respawn * 1500));
    }
  }, () => {}).then(() => { geladen = true; });

  function leave(c) {
    const sh = c.kn && S.get(c.kn);
    c.kn = "";
    if (sh) sh.subs.delete(c.id);
  }

  function msg(c, q) {
    if (!c.vis || typeof q.k !== "string" || !KEY_RE.test(q.k)) return;
    if (!geladen) { lade.then(() => { if (players.get(c.id) === c) msg(c, q); }); return; }
    const t = now();
    if (q.t === "kj") {
      if (+q.k.split(":")[0] !== c.d.w || c.d.in) return;
      if (c.kn && c.kn !== q.k) leave(c);
      const sh = shard(q.k);
      if (!sh) return;
      sh.subs.add(c.id); c.kn = q.k;
      send(c, { t: "kn", k: sh.key, full: 1, x: liste(sh, t) });
      return;
    }
    if (q.t !== "kn" || c.kn !== q.k) return;
    const sh = S.get(q.k);
    if (!sh || !sh.subs.has(c.id) || !okId(q.id) || !fin(q.x) || !fin(q.y)) return;
    const id = q.id, x = Math.round(q.x), y = Math.round(q.y);
    if (t - (c.knT || 0) < 800) { send(c, { t: "kn", k: sh.key, no: [id, 0], why: "schnell" }); return; }
    // Der Spieler muss in dieser Welt, draußen, am Leben und bei der Stelle sein
    if (c.d.w !== sh.w || c.d.in || c.d.al === 0 || Math.abs((c.d.x || 0) - x) > NAH || Math.abs((c.d.y || 0) - y) > NAH) { send(c, { t: "kn", k: sh.key, no: [id, 0], why: "fern" }); return; }
    // Eine Stelle liegt immer am selben Ort: wer etwas anderes behauptet, bekommt sie nicht
    const p = sh.pos.get(id);
    if (p && (Math.abs(p[0] - x) > 40 || Math.abs(p[1] - y) > 40)) { send(c, { t: "kn", k: sh.key, no: [id, 0], why: "ort" }); return; }
    const at = sh.weg.get(id);
    if (at && at > t) { send(c, { t: "kn", k: sh.key, no: [id, rest(at, t)], why: "weg" }); return; }
    if (!p) sh.pos.set(id, [x, y]);
    c.knT = t;
    const neu = t + respawn * 1000 * (0.85 + 0.3 * rand()), s = rest(neu, t);
    sh.weg.set(id, neu);
    send(c, { t: "kn", k: sh.key, ok: [id, s] });
    for (const o of sh.subs) { if (o === c.id) continue; const z = players.get(o); if (z && z.vis && z.kn === sh.key) send(z, { t: "kn", k: sh.key, x: [[id, s]] }); else if (!z) sh.subs.delete(o); }
    merke();
    return true;
  }

  // Dev: alle Stellen sofort nachwachsen lassen
  function reset() {
    for (const sh of S.values()) {
      sh.weg.clear();
      for (const o of sh.subs) { const z = players.get(o); if (z && z.vis && z.kn === sh.key) send(z, { t: "kn", k: sh.key, full: 1, x: [] }); }
    }
    merke();
    return true;
  }

  function count() { const t = now(); let n = 0; for (const sh of S.values()) { putz(sh, t); n += sh.weg.size; } return n; }

  return { msg, leave, reset, count, flush, bereit: () => lade };
}
