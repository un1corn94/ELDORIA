// Chroniken von Eldoria – gemeinsame Monster in den Gebieten (Stufe B2, Teil 1)
// Jedes Spiel verteilt die Monster einer Welt nach demselben Muster, deshalb hat jedes Monster überall
// dieselbe Nummer. Der Server führt nur die Monster, die gerade jemand bekämpft (Leben, Ort, Ziel),
// und merkt sich, welche besiegt sind und wann sie wiederkommen. Alle anderen stehen einfach an ihrem Platz.
//
// Schlüssel einer Monsterliste: "<Welt>:<Prüfwert der Liste>". Spiele mit anderer Liste (andere Fassung)
// bekommen ihre eigene, damit nichts durcheinandergerät.

const KEY_RE = /^\d{1,2}:[a-z0-9]{1,16}$/;
const NEAR = 2800; // bis hierher bekommt ein Spieler die Bewegungen eines Monsters
const num = (v, lo, hi, d) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const okId = (v) => Number.isInteger(v) && v >= 0 && v < 6000;

// Grundwerte eines Monsters, wie das Spiel sie mitschickt: [nr, leben, tempo, größe, schlagpause, platzX, platzY, wiederkehr, x, y, art]
// art: 0 = gewöhnlich, 1 = Elite-Gegner, 2 = Helfer eines Bosses (folgt weiter, kehrt nicht heim, kommt nicht wieder)
function template(a) {
  if (!Array.isArray(a) || !okId(a[0])) return null;
  const t = {
    mx: Math.round(num(a[1], 1, 1e9, 0)), spd: num(a[2], 5, 400, 0), size: num(a[3], 4, 200, 0), acd: num(a[4], 0.3, 10, 0),
    sx: Math.round(num(a[5], -1e6, 1e6, NaN)), sy: Math.round(num(a[6], -1e6, 1e6, NaN)), rs: num(a[7], 2, 600, 8),
  };
  if (!t.mx || !t.spd || !t.size || !t.acd || !Number.isFinite(t.sx) || !Number.isFinite(t.sy)) return null;
  t.kind = a[10] === 1 || a[10] === 2 ? a[10] : 0;
  const far = t.kind === 2 ? 1400 : 700;
  t.x = Math.round(num(a[8], t.sx - far, t.sx + far, t.sx)); t.y = Math.round(num(a[9], t.sy - far, t.sy + far, t.sy));
  return t;
}

export function createMobs({ players, send, onKill }) {
  const S = new Map(); // Schlüssel -> Monsterliste einer Welt
  let round = 0;

  const who = (id) => { const c = players.get(id); return c && c.vis ? c : null; };
  const fit = (sh, m, c) => !!c && c.d.w === sh.w && !c.d.in && c.d.al !== 0 && Math.abs((c.d.x || 0) - m.t.sx) < (m.t.kind === 2 ? 1700 : 900) && Math.abs((c.d.y || 0) - m.t.sy) < (m.t.kind === 2 ? 1700 : 900);
  const view = (m, me) => [m.id, Math.round(m.x), Math.round(m.y), Math.max(0, Math.round(m.hp)), m.foe, m.state, me];

  function leave(c) {
    const sh = c.mob && S.get(c.mob);
    c.mob = "";
    if (sh) { sh.subs.delete(c.id); for (const m of sh.mobs.values()) m.thr.delete(c.id); }
  }

  function die(sh, m) {
    sh.evD.push([m.id, [...m.did]]);
    sh.mobs.delete(m.id);
    if (onKill && m.t.kind !== 2) onKill(m.did); // herbeigerufene Helfer zählen nicht
    if (m.t.kind !== 2) sh.dead.set(m.id, { at: Date.now() + m.t.rs * 1000, sx: m.t.sx, sy: m.t.sy, free: m.t.kind === 1 });
  }

  function msg(c, q) {
    if (!c.vis || typeof q.k !== "string" || !KEY_RE.test(q.k)) return;
    if (q.t === "mj") {
      if (+q.k.split(":")[0] !== c.d.w || c.d.in) return;
      if (c.mob && c.mob !== q.k) leave(c);
      let sh = S.get(q.k);
      if (!sh) { if (S.size >= 64) return; sh = { key: q.k, w: c.d.w, subs: new Set(), mobs: new Map(), dead: new Map(), evD: [], evR: [], evI: [], hits: [], idle: 0 }; S.set(q.k, sh); }
      sh.subs.add(c.id); c.mob = q.k;
      const now = Date.now(), u = [], x = [];
      for (const m of sh.mobs.values()) { const e = m.thr.get(c.id); u.push(view(m, e ? Math.round(e.dmg) : 0)); }
      for (const [id, d] of sh.dead) x.push([id, Math.max(0, Math.ceil((d.at - now) / 1000))]);
      send(c, { t: "m", k: sh.key, full: 1, u, x });
      return;
    }
    if (q.t !== "ma" || c.mob !== q.k) return;
    const sh = S.get(q.k);
    if (!sh || !sh.subs.has(c.id) || !Array.isArray(q.a) || q.a.length > 60) return;
    const tp = new Map();
    if (Array.isArray(q.n)) for (const a of q.n.slice(0, 60)) { const t = template(a); if (t) tp.set(a[0], t); }
    for (const a of q.a) {
      if (!Array.isArray(a) || !okId(a[0])) continue;
      const id = a[0], d = num(a[1], 0, 1e9, 0);
      let m = sh.mobs.get(id);
      if (!m) {
        const t = tp.get(id);
        if (!t || sh.dead.has(id) || sh.mobs.size >= 1500) continue;
        m = { id, t, x: t.x, y: t.y, hp: t.mx, state: 1, foe: c.id, thr: new Map(), did: new Set(), atkT: 0.5, slow: 0, stun: 0, look: 1 };
        sh.mobs.set(id, m);
      }
      if (m.state === 2 || !fit(sh, m, c)) continue; // kehrt gerade heim oder Spieler zu weit weg
      if (a[4]) { m.thr.delete(c.id); continue; } // „lass von mir ab“ (Spieler ist in der Stadt)
      let e = m.thr.get(c.id);
      if (!e) { e = { dmg: 0, thr: 0 }; m.thr.set(c.id, e); }
      if (a[2] > 0) m.slow = Math.max(m.slow, num(a[2], 0, 8, 0));
      if (a[3] > 0) m.stun = Math.max(m.stun, num(a[3], 0, 6, 0));
      if (d > 0) { e.dmg += d; e.thr += d * (q.tk ? 3 : 1); m.did.add(c.id); m.hp -= d; if (m.hp <= 0) die(sh, m); }
    }
  }

  function step(sh, m, dt) {
    if (m.state === 2) {
      const d = Math.hypot(m.t.sx - m.x, m.t.sy - m.y), s = m.t.spd * 1.6 * dt;
      m.hp = Math.min(m.t.mx, m.hp + m.t.mx * 0.5 * dt);
      if (d <= Math.max(8, s)) { sh.evI.push(m.id); sh.mobs.delete(m.id); }
      else { m.x += ((m.t.sx - m.x) / d) * s; m.y += ((m.t.sy - m.y) / d) * s; }
      return;
    }
    for (const id of [...m.thr.keys()]) if (!fit(sh, m, who(id))) m.thr.delete(id);
    m.look -= dt;
    if (m.look <= 0 || !m.thr.has(m.foe)) {
      m.look = 1;
      let best = "", bt = -1;
      for (const [id, e] of m.thr) { const t = e.thr * (id === m.foe ? 1.1 : 1) + 1; if (t > bt) { bt = t; best = id; } }
      m.foe = best;
    }
    const foe = who(m.foe);
    if (!foe || Math.hypot(m.x - m.t.sx, m.y - m.t.sy) > (m.t.kind === 2 ? 1200 : 480)) {
      if (m.t.kind === 2) { sh.evD.push([m.id, []]); sh.mobs.delete(m.id); return; } // ein Helfer ohne Ziel verschwindet
      m.state = 2; m.foe = ""; m.thr.clear(); m.did.clear(); m.stun = 0; m.slow = 0; return;
    }
    if (m.slow > 0) m.slow -= dt;
    m.atkT -= dt;
    if (m.stun > 0) { m.stun -= dt; return; }
    const fx = foe.d.x, fy = foe.d.y, d = Math.hypot(fx - m.x, fy - m.y), reach = m.t.size + 20;
    if (d > reach) { const s = Math.min(d - reach + 1, m.t.spd * (m.slow > 0 ? 0.45 : 1) * dt); m.x += ((fx - m.x) / d) * s; m.y += ((fy - m.y) / d) * s; }
    else if (m.atkT <= 0) { m.atkT = m.t.acd; sh.hits.push([m.id, m.foe]); }
  }

  function tick(dt) {
    round++;
    const now = Date.now();
    for (const sh of S.values()) {
      for (const id of [...sh.subs]) { const c = players.get(id); if (!c || !c.vis || c.d.w !== sh.w || c.d.in || c.mob !== sh.key) { sh.subs.delete(id); for (const m of sh.mobs.values()) m.thr.delete(id); } }
      if (!sh.subs.size && !sh.mobs.size) { if (++sh.idle > 2500) S.delete(sh.key); continue; }
      sh.idle = 0;
      for (const m of [...sh.mobs.values()]) step(sh, m, dt);
      // besiegte Monster kommen zurück – aber nicht, solange jemand genau auf ihrem Platz steht
      if (round % 4 === 0) for (const [id, d] of sh.dead) {
        if (now < d.at) continue;
        let blocked = false;
        if (!d.free) for (const sid of sh.subs) { const c = who(sid); if (c && c.d.al !== 0 && Math.abs((c.d.x || 0) - d.sx) < 200 && Math.abs((c.d.y || 0) - d.sy) < 200) { blocked = true; break; } }
        if (blocked && now - d.at < 60000) continue;
        sh.dead.delete(id); sh.evR.push(id);
      }
      const ev = sh.evD.length || sh.evR.length || sh.evI.length, mov = round % 2 === 0 && sh.mobs.size > 0;
      if (!ev && !mov && !sh.hits.length) continue;
      for (const id of sh.subs) {
        const c = who(id);
        if (!c || c.dead) continue;
        const o = { t: "m", k: sh.key }, px = c.d.x || 0, py = c.d.y || 0;
        let any = false;
        if (mov) { const u = []; for (const m of sh.mobs.values()) if (Math.abs(m.x - px) < NEAR && Math.abs(m.y - py) < NEAR) { const e = m.thr.get(id); u.push(view(m, e ? Math.round(e.dmg) : 0)); } if (u.length) { o.u = u; any = true; } }
        if (sh.hits.length) { const h = sh.hits.filter((x) => { if (x[1] === id) return true; const m = sh.mobs.get(x[0]); return !!m && Math.abs(m.x - px) < NEAR && Math.abs(m.y - py) < NEAR; }); if (h.length) { o.h = h; any = true; } }
        if (sh.evD.length) { o.d = sh.evD; any = true; }
        if (sh.evR.length) { o.r = sh.evR; any = true; }
        if (sh.evI.length) { o.i = sh.evI; any = true; }
        if (any) send(c, o);
      }
      sh.evD = []; sh.evR = []; sh.evI = []; sh.hits = [];
    }
  }

  return { msg, tick, leave, count: () => { let n = 0; for (const sh of S.values()) n += sh.mobs.size; return n; } };
}
