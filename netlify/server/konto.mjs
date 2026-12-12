// Chroniken von Eldoria – Konten
// Ein Konto hat einen Namen und ein Passwort und bis zu acht Helden. Die Spielstände der Helden
// liegen im Speicher des Servers; jeder Heldenname gehört genau einem Konto.
// Diese Datei kennt den Speicher nur über fünf Funktionen (get, getText, setJSON, setText, del),
// damit sie sich auch ohne Netlify prüfen lässt.
//
// Schlüssel im Speicher:
//   k/<konto>        Kontodaten { name, salt, hash, pv, seit, slots: { platz: { name, rev, lv, ck, t } } }
//   s/<konto>/<platz> Spielstand des Helden (Text, so wie ihn das Spiel speichert)
//   n/<heldenname>   wem der Heldenname gehört { k: konto, i: platz }
//   sys/geheim       Geheimnis, mit dem Anmelde-Marken unterschrieben werden

import { scrypt, randomBytes, createHmac, createHash, timingSafeEqual } from "node:crypto";

const NSLOTS = 8; // Helden je Konto
const MAXSAVE = 300000; // Zeichen je Spielstand
const TOKDAYS = 60; // so lange gilt eine Anmeldung
const DEVHASH = "9ac64e562b53b845a48ef81a15cc4dc09d6c4ce784886319bdd8fcc34fc7e415"; // derselbe Wert wie im Spiel
const DEVSALT = "eldoria-dev-1|";

const norm = (s) => String(s).normalize("NFKC").trim().replace(/\s+/g, " ");
const keyOf = (s) => encodeURIComponent(norm(s).toLowerCase());
const NAME_RE = /^[\p{L}\p{N}](?:[\p{L}\p{N} _.'-]{0,14}[\p{L}\p{N}])?$/u;
const okName = (s, min) => typeof s === "string" && s.length <= 40 && norm(s).length >= min && norm(s).length <= 16 && NAME_RE.test(norm(s));
const okPw = (s) => typeof s === "string" && s.length >= 6 && s.length <= 72;
const okSlot = (i) => Number.isInteger(i) && i >= 0 && i < NSLOTS;
const b64 = (buf) => Buffer.from(buf).toString("base64url");

const hashPw = (pw, salt) => new Promise((res, rej) => scrypt(pw, salt, 32, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? rej(e) : res(k))));
function devOk(pw) {
  if (typeof pw !== "string" || !pw || pw.length > 100) return false;
  let h = createHash("sha256").update(DEVSALT + pw.trim().toLowerCase()).digest();
  for (let i = 0; i < 20000; i++) h = createHash("sha256").update(h).digest();
  return timingSafeEqual(h, Buffer.from(DEVHASH, "hex"));
}

const ok = (o) => ({ status: 200, json: { ok: true, ...o } });
const no = (status, err, o) => ({ status, json: { ok: false, err, ...o } });

// quelle: Speicher der normalen Seite (nur beim Testserver). Wer sich auf dem Testserver mit seinem normalen Konto
// anmeldet, bekommt das Konto samt einer Kopie seiner Helden einmal dorthin übertragen; danach laufen beide getrennt.
export function createAccounts(store, { quelle = null } = {}) {
  let geheim = null;
  const locks = new Map(); // ein Vorgang je Konto zur selben Zeit
  const fails = new Map(); // Fehlversuche: Schlüssel -> { n, until }
  const regs = new Map(); // neue Konten je Adresse
  const stat = { konten: 0, anmeldungen: 0, gespeichert: 0 };

  async function lock(k, fn) {
    const prev = locks.get(k) || Promise.resolve();
    let release;
    const mine = new Promise((r) => (release = r));
    const chain = prev.then(() => mine);
    locks.set(k, chain);
    await prev;
    try { return await fn(); } finally { release(); if (locks.get(k) === chain) locks.delete(k); }
  }

  const blocked = (k) => { const f = fails.get(k); return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 1000) : 0; };
  function fail(k, free, step) {
    if (fails.size > 5000) fails.clear();
    const f = fails.get(k) || { n: 0, until: 0 };
    f.n++;
    if (f.n > free) f.until = Date.now() + Math.min(900, step * (f.n - free) ** 2) * 1000;
    fails.set(k, f);
  }

  async function secret() {
    if (geheim) return geheim;
    let s = await store.get("sys/geheim");
    if (!s || typeof s.s !== "string") {
      await store.setJSON("sys/geheim", { s: b64(randomBytes(32)) }, { onlyIfNew: true });
      s = await store.get("sys/geheim");
    }
    if (!s || typeof s.s !== "string") throw new Error("Speicher liefert kein Geheimnis");
    geheim = Buffer.from(s.s, "base64url");
    return geheim;
  }

  async function token(key, rec) {
    const body = b64(JSON.stringify({ k: key, p: rec.pv, e: Date.now() + TOKDAYS * 864e5 }));
    return "e1." + body + "." + b64(createHmac("sha256", await secret()).update(body).digest());
  }

  // Prüft eine Anmelde-Marke und liefert das Konto dazu (oder null)
  async function who(t) {
    if (typeof t !== "string" || t.length > 600) return null;
    const p = t.split(".");
    if (p.length !== 3 || p[0] !== "e1") return null;
    const sig = Buffer.from(p[2], "base64url"), want = createHmac("sha256", await secret()).update(p[1]).digest();
    if (sig.length !== want.length || !timingSafeEqual(sig, want)) return null;
    let d;
    try { d = JSON.parse(Buffer.from(p[1], "base64url").toString("utf8")); } catch { return null; }
    if (!d || typeof d.k !== "string" || !(d.e > Date.now())) return null;
    const rec = await store.get("k/" + d.k);
    if (!rec || rec.pv !== d.p) return null;
    return { key: d.k, rec, exp: d.e };
  }

  async function slotsOut(key, rec) {
    const out = {};
    await Promise.all(Object.keys(rec.slots || {}).map(async (i) => {
      const s = rec.slots[i];
      out[i] = { rev: s.rev, name: s.name, t: s.t, d: s.rev > 0 ? await store.getText("s/" + key + "/" + i) : null };
    }));
    return out;
  }

  async function register(b, ip) {
    if (!okName(b.name, 3)) return no(400, "name_form");
    if (!okPw(b.pw)) return no(400, "pw_form");
    const now = Date.now(), list = (regs.get(ip) || []).filter((t) => now - t < 3600e3);
    if (ip && list.length >= 10) return no(429, "oft");
    const key = keyOf(b.name), salt = b64(randomBytes(16));
    if (quelle && (await quelle.get("k/" + key))) return no(409, "normal");
    const rec = { v: 1, name: norm(b.name), salt, hash: b64(await hashPw(b.pw, salt)), pv: 1, seit: now, slots: {} };
    if (!(await store.setJSON("k/" + key, rec, { onlyIfNew: true }))) return no(409, "vergeben");
    if (regs.size > 5000) regs.clear();
    list.push(now); regs.set(ip, list); stat.konten++;
    return ok({ t: await token(key, rec), name: rec.name, slots: {} });
  }

  async function login(b, ip) {
    if (typeof b.name !== "string" || typeof b.pw !== "string" || b.name.length > 40 || b.pw.length > 72) return no(400, "form");
    const key = keyOf(b.name), w = Math.max(blocked("a:" + key), ip ? blocked("ip:" + ip) : 0);
    if (w) return no(429, "gesperrt", { warte: w });
    let rec = await store.get("k/" + key);
    if (quelle) {
      const k = await kopie(key, rec, b.pw);
      if (k) rec = k;
    }
    const got = await hashPw(b.pw, rec ? rec.salt : "kein-konto-kein-salz");
    if (!rec || !timingSafeEqual(got, Buffer.from(rec.hash, "base64url"))) { fail("a:" + key, 5, 10); if (ip) fail("ip:" + ip, 20, 5); return no(401, "falsch"); }
    fails.delete("a:" + key); stat.anmeldungen++;
    return ok({ t: await token(key, rec), name: rec.name, slots: await slotsOut(key, rec) });
  }

  // Konto der normalen Seite samt Helden in diesen Speicher kopieren – nur mit dem richtigen Passwort des normalen Kontos,
  // und nur, wenn es hier noch kein Konto mit dem Namen gibt (oder eins ohne Helden). Liefert den neuen Kontosatz oder null.
  async function kopie(key, here, pw) {
    if (here && Object.keys(here.slots || {}).length) return null;
    const src = await quelle.get("k/" + key);
    if (!src || !src.salt || !src.hash) return null;
    if (!timingSafeEqual(await hashPw(pw, src.salt), Buffer.from(src.hash, "base64url"))) return null;
    return lock(key, async () => {
      const cur = await store.get("k/" + key);
      if (cur && Object.keys(cur.slots || {}).length) return null;
      const rec = { v: 1, name: src.name, salt: src.salt, hash: src.hash, pv: (cur && cur.pv ? cur.pv : 0) + 1, seit: Date.now(), slots: {}, kopie: Date.now() };
      if (Array.isArray(src.gaben)) rec.gaben = src.gaben.slice(0, 40);
      if (src.shop) rec.shop = src.shop;
      for (const i of Object.keys(src.slots || {})) {
        const sl = src.slots[i], hk = keyOf(sl.name);
        const own = await store.get("n/" + hk);
        if (own && own.k !== key) continue; // Heldenname auf dem Testserver schon vergeben
        const text = sl.rev > 0 ? await quelle.getText("s/" + key + "/" + i) : null;
        await store.setJSON("n/" + hk, { k: key, i: +i });
        if (text) await store.setText("s/" + key + "/" + i, text);
        rec.slots[i] = { name: sl.name, rev: text ? 1 : 0, lv: sl.lv, ck: sl.ck, t: Date.now() };
      }
      await store.setJSON("k/" + key, rec);
      return rec;
    });
  }

  async function load(b) {
    const u = await who(b.t);
    if (!u) return no(401, "token");
    const o = { name: u.rec.name, slots: await slotsOut(u.key, u.rec) };
    if (u.exp - Date.now() < (TOKDAYS - 7) * 864e5) o.t = await token(u.key, u.rec); // Anmeldung verlängern
    return ok(o);
  }

  async function hero(b) {
    const u = await who(b.t);
    if (!u) return no(401, "token");
    if (!okSlot(b.i)) return no(400, "form");
    if (!okName(b.name, 2)) return no(400, "name_form");
    const name = norm(b.name), hk = keyOf(name);
    return lock(u.key, async () => {
      const rec = await store.get("k/" + u.key);
      if (!rec) return no(401, "token");
      if (rec.slots[b.i]) return no(409, "belegt");
      for (const i in rec.slots) if (keyOf(rec.slots[i].name) === hk) return no(409, "name");
      const own = await store.get("n/" + hk);
      if (own && own.k !== u.key) return no(409, "name");
      if (own) await store.setJSON("n/" + hk, { k: u.key, i: b.i });
      else if (!(await store.setJSON("n/" + hk, { k: u.key, i: b.i }, { onlyIfNew: true }))) return no(409, "name");
      rec.slots[b.i] = { name, rev: 0, lv: 1, ck: "", t: Date.now() };
      await store.setJSON("k/" + u.key, rec);
      return ok({ rev: 0, name });
    });
  }

  async function saveSlot(b) {
    const u = await who(b.t);
    if (!u) return no(401, "token");
    if (!okSlot(b.i) || !Number.isInteger(b.rev) || typeof b.d !== "string") return no(400, "form");
    if (b.d.length > MAXSAVE) return no(413, "gross");
    let sv;
    try { sv = JSON.parse(b.d); } catch { return no(400, "form"); }
    if (!sv || typeof sv !== "object" || typeof sv.name !== "string" || typeof sv.ck !== "string" || !(sv.lvl >= 1)) return no(400, "form");
    return lock(u.key, async () => {
      const rec = await store.get("k/" + u.key);
      if (!rec) return no(401, "token");
      const s = rec.slots[b.i];
      if (!s) return no(404, "kein");
      if (norm(sv.name) !== s.name) return no(400, "name");
      // w: Kennung des Geräts (Browsers), das speichert. Ist der Stand im Konto neuer, weil dasselbe Gerät
      // schon gespeichert hat und die Antwort nicht ankam (Zeitüberschreitung, Speichern beim Schließen oder
      // Neuladen der Seite), ist das kein Spiel auf einem anderen Gerät: dann gilt der Stand dieses Geräts.
      const w = typeof b.w === "string" && /^[A-Za-z0-9]{16,32}$/.test(b.w) ? b.w : "";
      const sa = Number.isFinite(sv.savedAt) ? sv.savedAt : 0;
      if (b.rev !== s.rev) {
        if (!(w && s.w === w && b.rev < s.rev)) return no(409, "alt", { rev: s.rev });
        if (sa && s.sa && sa < s.sa) return ok({ rev: s.rev }); // ein älterer Stand desselben Geräts kommt zu spät: nichts überschreiben
      }
      let text = b.d;
      // Ältere Fassungen des Spiels kennen Taschen und Lagertruhe nicht und lassen sie beim Speichern weg:
      // dann bleibt erhalten, was dazu schon im Konto liegt.
      if (!("chest" in sv)) {
        try {
          const old = JSON.parse((await store.getText("s/" + u.key + "/" + b.i)) || "null");
          if (old && typeof old === "object" && Array.isArray(old.chest)) {
            sv.chest = old.chest; sv.bags = old.bags | 0; sv.chestUp = old.chestUp | 0;
            const merged = JSON.stringify(sv);
            if (merged.length <= MAXSAVE) text = merged;
          }
        } catch { /* nichts zu übernehmen */ }
      }
      await store.setText("s/" + u.key + "/" + b.i, text);
      s.rev++; s.w = w || undefined; s.sa = sa || undefined; s.lv = Math.min(99, Math.max(1, Math.floor(sv.lvl))); s.ck = sv.ck.slice(0, 16); s.t = Date.now();
      await store.setJSON("k/" + u.key, rec);
      stat.gespeichert++;
      return ok({ rev: s.rev });
    });
  }

  async function remove(b) {
    const u = await who(b.t);
    if (!u) return no(401, "token");
    if (!okSlot(b.i)) return no(400, "form");
    return lock(u.key, async () => {
      const rec = await store.get("k/" + u.key);
      if (!rec) return no(401, "token");
      const s = rec.slots[b.i];
      if (!s) return ok({});
      const hk = keyOf(s.name), own = await store.get("n/" + hk);
      delete rec.slots[b.i];
      await store.setJSON("k/" + u.key, rec);
      await store.del("s/" + u.key + "/" + b.i);
      if (own && own.k === u.key) await store.del("n/" + hk);
      return ok({});
    });
  }

  async function setPw(key, rec, pw) {
    rec.salt = b64(randomBytes(16)); rec.hash = b64(await hashPw(pw, rec.salt)); rec.pv = (rec.pv || 1) + 1;
    await store.setJSON("k/" + key, rec);
  }

  async function changePw(b, ip) {
    const u = await who(b.t);
    if (!u) return no(401, "token");
    if (typeof b.alt !== "string" || b.alt.length > 72) return no(400, "form");
    if (!okPw(b.neu)) return no(400, "pw_form");
    const w = blocked("a:" + u.key);
    if (w) return no(429, "gesperrt", { warte: w });
    return lock(u.key, async () => {
      const rec = await store.get("k/" + u.key);
      if (!rec) return no(401, "token");
      if (!timingSafeEqual(await hashPw(b.alt, rec.salt), Buffer.from(rec.hash, "base64url"))) { fail("a:" + u.key, 5, 10); return no(401, "falsch"); }
      await setPw(u.key, rec, b.neu);
      return ok({ t: await token(u.key, rec) });
    });
  }

  // Der Betreiber setzt mit dem Dev-Passwort ein neues Passwort für ein Konto
  async function reset(b, ip) {
    const w = blocked("dev:" + ip);
    if (w) return no(429, "gesperrt", { warte: w });
    if (!devOk(b.dev)) { fail("dev:" + ip, 3, 60); return no(401, "dev"); }
    fails.delete("dev:" + ip);
    if (typeof b.name !== "string" || b.name.length > 40) return no(400, "form");
    if (!okPw(b.neu)) return no(400, "pw_form");
    const key = keyOf(b.name);
    return lock(key, async () => {
      const rec = await store.get("k/" + key);
      if (!rec) return no(404, "kein");
      await setPw(key, rec, b.neu);
      fails.delete("a:" + key);
      return ok({ name: rec.name, helden: Object.values(rec.slots).map((s) => s.name) });
    });
  }

  async function handle(b, ip) {
    if (!b || typeof b !== "object" || Array.isArray(b)) return no(400, "form");
    ip = String(ip || "");
    switch (b.a) {
      case "neu": return register(b, ip);
      case "an": return login(b, ip);
      case "laden": return load(b);
      case "held": return hero(b);
      case "sp": return saveSlot(b);
      case "weg": return remove(b);
      case "pw": return changePw(b, ip);
      case "reset": return reset(b, ip);
      default: return no(400, "form");
    }
  }

  // Für die gemeinsame Welt: Wer ist das, und welche Heldennamen gehören ihm?
  async function auth(t) {
    const u = await who(t);
    return u ? { key: u.key, names: Object.values(u.rec.slots || {}).map((s) => s.name), gaben: Array.isArray(u.rec.gaben) ? u.rec.gaben : [], shop: u.rec.shop || null } : null;
  }

  // Einen Kontosatz unter Sperre lesen, ändern und speichern (für den Shop): fn bekommt den frischen Satz
  async function mit(key, fn) {
    if (typeof key !== "string" || !key) return null;
    return lock(key, async () => {
      const rec = await store.get("k/" + key);
      if (!rec) return null;
      const out = fn(rec);
      await store.setJSON("k/" + key, rec);
      return out;
    });
  }

  // Dev-Passwort prüfen (für die Dev-Werkzeuge in der Welt). Fehlversuche bremsen wie beim Zurücksetzen eines Passworts.
  function dev(pw, ip) {
    const k = "dev:" + (ip || "?");
    const w = blocked(k);
    if (w) return { ok: false, warte: w };
    if (!devOk(pw)) { fail(k, 3, 60); return { ok: false, warte: blocked(k) }; }
    fails.delete(k);
    return { ok: true };
  }

  // Dev-Titel und Dev-Lichtscheine eines Kontos (Schlüssel beginnen mit "dv"): nur über das Dev-Werkzeug zu vergeben.
  async function gabe(key, id, on) {
    if (typeof key !== "string" || !key || typeof id !== "string" || !/^dv[a-z0-9]{1,14}$/.test(id)) return null;
    return lock(key, async () => {
      const rec = await store.get("k/" + key);
      if (!rec) return null;
      const g = new Set(Array.isArray(rec.gaben) ? rec.gaben : []);
      if (on) g.add(id); else g.delete(id);
      rec.gaben = [...g].slice(0, 40);
      await store.setJSON("k/" + key, rec);
      return rec.gaben;
    });
  }

  // Kurze Probe, ob der Speicher erreichbar ist (für den Zustandsbericht)
  let probe = { t: 0, v: "?" };
  async function health() {
    if (Date.now() - probe.t < 60000) return probe.v;
    try { await secret(); probe = { t: Date.now(), v: "ok" }; } catch (e) { probe = { t: Date.now(), v: "fehler: " + String((e && e.name) || e).slice(0, 60) }; }
    return probe.v;
  }

  return { handle, auth, health, stat, dev, gabe, mit };
}
