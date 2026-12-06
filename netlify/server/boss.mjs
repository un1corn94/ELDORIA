// Chroniken von Eldoria – gemeinsame Weltbosse (Stufe B1)
// Der Server führt für jeden Weltboss Leben, Ort, Ziel und die Abfolge der Fähigkeiten.
// Die Spiele melden den Schaden, den ihr Held austeilt, und zeigen den Boss so, wie der Server ihn führt.
// Wer von einer Fähigkeit getroffen wird, entscheidet weiter jedes Spiel für den eigenen Helden.
//
// Ein Boss wird über einen Schlüssel angesprochen: "<Welt>:<Art>:<n|h>" (h = heroisch).
// Die Grundwerte (Leben, Tempo, Größe …) liefert das erste Spiel, das den Boss sieht.

const KEY_RE = /^\d{1,2}:boss[234]?:[nh]$/;
const TAU = Math.PI * 2;
const LEASH = 750; // so weit folgt der Boss von seinem Platz weg
const ZONE = 950; // wer weiter vom Platz weg ist, kämpft nicht mehr mit
const MORE = 0.7; // jeder weitere Kämpfer bringt 70 % seines Boss-Lebens zusätzlich
const rnd = (a, b) => a + Math.random() * (b - a);
const num = (v, lo, hi, d) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

function template(t) {
  if (!t || typeof t !== "object") return null;
  const o = {
    mx: Math.round(num(t.mx, 1, 1e9, 0)), spd: num(t.spd, 10, 400, 0), size: num(t.size, 5, 200, 0), acd: num(t.acd, 0.3, 10, 0),
    aggro: num(t.aggro, 0, 600, 0), sx: Math.round(num(t.sx, -1e6, 1e6, NaN)), sy: Math.round(num(t.sy, -1e6, 1e6, NaN)),
    ring: t.ring ? 1 : 0, hero: t.hero ? 1 : 0, lv: Math.round(num(t.lv, 1, 99, 1)),
  };
  return o.mx && o.spd && o.size && o.acd && Number.isFinite(o.sx) && Number.isFinite(o.sy) ? o : null;
}

// players: Kennung -> Spieler (mit .d = letzter Stand, .vis, .dead); send(spieler, nachricht)
export function createBosses({ players, send, respawn = 120, onKill }) {
  const B = new Map();

  // auch wer gerade kurz die Verbindung verloren hat (er bleibt einige Sekunden stehen), kämpft weiter mit
  const who = (id) => { const c = players.get(id); return c && c.vis ? c : null; };
  const here = (b, c) => c.d.w === b.w && !c.d.in;
  // darf mitkämpfen: lebt, ist in der Welt des Bosses und nicht zu weit von dessen Platz weg
  const fit = (b, c) => !!c && here(b, c) && c.d.al !== 0 && Math.abs((c.d.x || 0) - b.t.sx) < ZONE && Math.abs((c.d.y || 0) - b.t.sy) < ZONE;

  function fresh(b) {
    Object.assign(b, { x: b.t.sx, y: b.t.sy, mx: b.t.mx, hp: b.t.mx, state: 0, foe: "", enr: 0, ph: 0, spT: 5, sk: 0, cast: 0, vol: null, jump: null, atkT: 0, slow: 0, look: 0 });
    b.thr.clear(); b.did.clear();
  }

  function make(key, t) {
    const b = { key, w: +key.split(":")[0], hero: key.endsWith(":h") ? 1 : 0, t, alive: 1, resp: 0, thr: new Map(), did: new Set(), subs: new Map(), ev: [], dirty: true, idle: 0 };
    fresh(b);
    B.set(key, b);
    return b;
  }

  const state = (b) => [b.alive, Math.round(b.x), Math.round(b.y), Math.max(0, Math.round(b.hp)), Math.round(b.mx), b.state, b.foe, b.enr, b.alive ? 0 : Math.max(0, Math.ceil((b.resp - Date.now()) / 1000))];

  // Leben des Bosses an die Zahl der Kämpfer anpassen (das Verhältnis bleibt gleich)
  function rescale(b) {
    let sum = 0, first = true;
    for (const id of b.thr.keys()) { const s = b.subs.get(id); const h = s ? s.mx : b.t.mx; sum += first ? h : h * MORE; first = false; }
    const mx = Math.max(b.t.mx > 0 ? 1 : 0, Math.round(sum || b.t.mx));
    if (mx !== b.mx) { b.hp = Math.max(1, (b.hp / b.mx) * mx); b.mx = mx; }
  }

  function engage(b, id) {
    if (!b.thr.has(id)) { b.thr.set(id, { dmg: 0, thr: 0 }); rescale(b); }
    if (b.state === 0) { b.state = 1; b.foe = id; b.spT = 5; b.atkT = 0.6; b.look = 1; }
  }

  function reset(b) {
    b.state = 2; b.foe = ""; b.enr = 0; b.ph = 0; b.sk = 0; b.cast = 0; b.vol = null; b.jump = null; b.slow = 0;
    b.thr.clear(); b.did.clear(); b.ev.push({ e: "reset" });
  }

  function die(b) {
    b.ev.push({ e: "dead", by: [...b.did] });
    if (onKill) onKill([...b.did]);
    b.alive = 0; b.resp = Date.now() + respawn * 1000; b.hp = 0; b.state = 0; b.foe = ""; b.thr.clear(); b.cast = 0; b.vol = null; b.jump = null; b.enr = 0;
  }

  function pickFoe(b) {
    let best = "", bt = -1;
    for (const [id, e] of b.thr) {
      const c = who(id);
      if (!fit(b, c)) continue;
      const t = e.thr * (id === b.foe ? 1.1 : 1) + 1;
      if (t > bt) { bt = t; best = id; }
    }
    return best;
  }

  function step(b, dt) {
    if (!b.alive) {
      if (Date.now() >= b.resp) { b.alive = 1; fresh(b); b.dirty = true; }
      return;
    }
    if (b.state === 0) {
      // wartet: wer in die Nähe kommt, wird angegriffen (nicht, wenn er dem Boss weit überlegen ist)
      if (b.t.aggro > 0) for (const id of b.subs.keys()) {
        const c = who(id);
        if (fit(b, c) && b.t.lv >= (c.d.lv || 1) - 5 && Math.hypot(c.d.x - b.x, c.d.y - b.y) < b.t.aggro) { engage(b, id); b.dirty = true; break; }
      }
      return;
    }
    b.dirty = true;
    if (b.state === 2) {
      const d = Math.hypot(b.t.sx - b.x, b.t.sy - b.y), s = b.t.spd * 1.6 * dt;
      b.hp = Math.min(b.mx, b.hp + b.mx * 0.5 * dt);
      if (d <= Math.max(8, s)) { fresh(b); }
      else { b.x += ((b.t.sx - b.x) / d) * s; b.y += ((b.t.sy - b.y) / d) * s; }
      return;
    }
    // --- im Kampf
    for (const id of [...b.thr.keys()]) if (!fit(b, who(id))) b.thr.delete(id);
    b.look -= dt;
    if (b.look <= 0 || !b.thr.has(b.foe)) { b.look = 1; b.foe = pickFoe(b); }
    const foe = who(b.foe);
    if (!foe || Math.hypot(b.x - b.t.sx, b.y - b.t.sy) > LEASH) { reset(b); return; }
    const fx = foe.d.x, fy = foe.d.y, hpP = b.hp / b.mx;
    if (!b.enr && hpP < 0.3) { b.enr = 1; b.ev.push({ e: "enr" }); }
    if ((b.ph < 1 && hpP < 0.7) || (b.ph < 2 && hpP < 0.4)) {
      b.ph++;
      const p = []; // die Plätze der Helfer legt der Server fest, damit sie bei allen am selben Ort erscheinen
      for (let i = 0; i < 3 + b.ph; i++) { const a = rnd(0, TAU); p.push([Math.round(b.x + Math.cos(a) * 120), Math.round(b.y + Math.sin(a) * 120)]); }
      b.ev.push({ e: "adds", ph: b.ph, p });
    }
    if (b.jump) {
      b.jump.t -= dt;
      if (b.jump.t <= 0) {
        b.x = b.jump.x; b.y = b.jump.y; b.jump = null;
        if (b.hero && !b.cast) { b.cast = 1.1; b.ev.push({ e: "cast", t: 1.1, r: 200, a: 1 }); }
      }
    }
    if (b.vol) {
      b.vol.t -= dt;
      if (b.vol.t <= 0) { b.vol.t = 0.5; b.vol.n--; b.ev.push({ e: "imp", x: Math.round(fx), y: Math.round(fy), r: 66, t: 0.95, m: 1.1 }); if (b.vol.n <= 0) b.vol = null; }
    }
    b.spT -= dt * (b.enr ? 1.5 : 1);
    if (b.cast) { b.cast -= dt; if (b.cast <= 0) { b.cast = 0; b.spT = rnd(3.5, 5); } return; }
    if (b.spT <= 0) {
      b.sk++;
      const k = b.sk % (b.hero ? 5 : b.t.ring ? 4 : 3);
      if (k === 1) { b.cast = 1.4; b.ev.push({ e: "cast", t: 1.4, r: 230, a: 0 }); return; }
      if (k === 2) {
        const n = b.enr ? 9 : 6, p = [];
        for (let i = 0; i < n; i++) { const a = rnd(0, TAU), d = i ? rnd(60, 230) : 0; p.push([Math.round(fx + Math.cos(a) * d), Math.round(fy + Math.sin(a) * d), Math.round((1.2 + i * 0.22) * 100) / 100]); }
        b.ev.push({ e: "met", p }); b.spT = rnd(4, 5.5);
      } else if (k === 3) { b.ev.push({ e: "ring", x: Math.round(fx), y: Math.round(fy) }); b.spT = 2; }
      else if (k === 4) { b.vol = { n: b.enr ? 8 : 6, t: 0.3 }; b.ev.push({ e: "vol" }); b.spT = rnd(4.5, 5.5); }
      else { b.jump = { x: Math.round(fx), y: Math.round(fy), t: 1.2 }; b.ev.push({ e: "jump", x: b.jump.x, y: b.jump.y, t: 1.2 }); b.spT = rnd(4, 5.5); }
    }
    // --- hinlaufen und zuschlagen
    if (b.slow > 0) b.slow -= dt;
    b.atkT -= dt;
    const d = Math.hypot(fx - b.x, fy - b.y), reach = b.t.size + 20;
    if (d > reach) { const s = Math.min(d - reach + 1, b.t.spd * (b.enr ? 1.3 : 1) * (b.slow > 0 ? 0.45 : 1) * dt); b.x += ((fx - b.x) / d) * s; b.y += ((fy - b.y) / d) * s; }
    else if (b.atkT <= 0) { b.atkT = b.t.acd * (b.enr ? 0.7 : 1); b.ev.push({ e: "hit", to: b.foe }); }
  }

  function msg(c, m) {
    if (!c.vis || typeof m.k !== "string" || !KEY_RE.test(m.k)) return;
    if (m.t === "bj") {
      if (+m.k.split(":")[0] !== c.d.w || c.d.in) return;
      const t = template(m.tpl);
      if (!t) return;
      t.hero = m.k.endsWith(":h") ? 1 : 0;
      if (c.boss && c.boss !== m.k) leave(c);
      let b = B.get(m.k);
      if (!b) { if (B.size >= 24) return; b = make(m.k, t); }
      else if (b.alive && b.state === 0 && !b.thr.size && b.subs.size === 0) { b.t = t; fresh(b); } // niemand da: Werte auffrischen
      b.subs.set(c.id, { mx: t.mx });
      c.boss = m.k;
      const e = b.thr.get(c.id);
      send(c, { t: "b", k: b.key, s: state(b), me: e ? Math.round(e.dmg) : 0, full: 1 });
    } else if (m.t === "bd") {
      const b = B.get(m.k);
      if (!b || c.boss !== m.k || !b.subs.has(c.id) || !b.alive || b.state === 2 || !fit(b, c)) return;
      const d = num(m.d, 0, 1e9, 0);
      if (!(d > 0) && !m.sl) return;
      engage(b, c.id);
      const e = b.thr.get(c.id);
      e.dmg += d; e.thr += d * (m.tk ? 3 : 1); if (d > 0) b.did.add(c.id);
      if (m.sl) b.slow = 2;
      b.hp -= d; b.dirty = true;
      if (b.hp <= 0) die(b);
    } else if (m.t === "bl") leave(c);
  }

  function leave(c) {
    const b = c.boss && B.get(c.boss);
    c.boss = "";
    if (b) { b.subs.delete(c.id); b.thr.delete(c.id); }
  }

  let round = 0;
  function tick(dt) {
    round++;
    for (const b of B.values()) {
      for (const id of [...b.subs.keys()]) { const c = players.get(id); if (!c || !c.vis || !here(b, c) || c.boss !== b.key) { b.subs.delete(id); b.thr.delete(id); } }
      if (!b.subs.size && b.alive && b.state === 0) { if (++b.idle > 500) B.delete(b.key); continue; }
      b.idle = 0;
      step(b, dt);
      const changed = b.dirty || b.ev.length > 0;
      if (!changed && !(b.lag && round % 8 === 0)) continue;
      const s = state(b), ev = b.ev.length ? b.ev : undefined, big = ev && ev.some((e) => e.e === "dead" || e.e === "reset");
      let lag = false;
      for (const [id, sub] of b.subs) {
        const c = who(id);
        if (!c || (!changed && !sub.stale)) continue;
        // weit weg: nur etwa einmal je Sekunde und ohne die einzelnen Fähigkeiten
        const far = Math.abs((c.d.x || 0) - b.x) > 3000 || Math.abs((c.d.y || 0) - b.y) > 3000;
        if (far && !big && round % 8) { sub.stale = true; lag = true; continue; }
        const e = b.thr.get(id);
        send(c, { t: "b", k: b.key, s, me: e ? Math.round(e.dmg) : 0, ev: far && !big ? undefined : ev });
        sub.stale = false;
      }
      b.lag = lag;
      b.ev = []; b.dirty = false;
    }
  }

  return { msg, tick, leave, count: () => B.size };
}
