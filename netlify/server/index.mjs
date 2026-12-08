// Chroniken von Eldoria – Server (Netlify Server).
// /api/welt  als WebSocket: die gemeinsame Welt. Als normale Anfrage: kurzer Zustandsbericht.
// /api/konto als POST: Konten (anmelden, Helden laden und speichern).
import { upgradeWebSocket, getWebSockets, onShutdown } from "@netlify/server";
import { getStore } from "@netlify/blobs";
import { createWorld } from "./welt.mjs";
import { createAccounts } from "./konto.mjs";

// Der Speicher bleibt über neue Fassungen hinweg erhalten und liegt wie der Server in Frankfurt.
const lager = () => getStore({ name: "eldoria-konten", consistency: "strong", region: "eu-central-1" });
const store = {
  get: (k) => lager().get(k, { type: "json" }),
  getText: (k) => lager().get(k, { type: "text" }),
  setJSON: async (k, v, o) => (await lager().setJSON(k, v, o && o.onlyIfNew ? { onlyIfNew: true } : undefined)).modified !== false,
  setText: async (k, v) => { await lager().set(k, v); },
  del: (k) => lager().delete(k),
};

const konten = createAccounts(store);
const welt = createWorld({ auth: (marke) => konten.auth(marke), dev: (pw, ip) => konten.dev(pw, ip), gabe: (k, id, an) => konten.gabe(k, id, an), mit: (k, fn) => konten.mit(k, fn), store, bossRespawn: Number(process.env.ELDORIA_BOSS_RESPAWN) || 120, knotenRespawn: Number(process.env.ELDORIA_KNOTEN_RESPAWN) || 3600, ereignisTakt: Number(process.env.ELDORIA_EREIGNIS_TAKT) || 7200, ereignisDauer: Number(process.env.ELDORIA_EREIGNIS_DAUER) || 600 });

const antwort = (status, daten) => Response.json(daten, { status, headers: { "cache-control": "no-store" } });

export default async (req, context) => {
  const { pathname } = new URL(req.url);
  const ip = (context && context.ip) || "";

  if (pathname === "/api/welt") {
    if ((req.headers.get("upgrade") || "").toLowerCase() === "websocket") {
      const { socket, response } = upgradeWebSocket(req, { idleTimeout: 30 });
      const spieler = welt.join(socket, { ip });
      socket.onmessage = (ev) => spieler.message(ev.data);
      socket.onclose = () => spieler.close();
      socket.onerror = () => spieler.close();
      return response;
    }
    return antwort(200, { ...welt.status(), speicher: await konten.health(), adresse: ip ? "ja" : "nein", ...konten.stat });
  }

  if (pathname === "/api/konto") {
    if (req.method !== "POST") return antwort(405, { ok: false, err: "form" });
    if ((+req.headers.get("content-length") || 0) > 400000) return antwort(413, { ok: false, err: "gross" });
    let body;
    try {
      const text = await req.text();
      if (text.length > 400000) return antwort(413, { ok: false, err: "gross" });
      body = JSON.parse(text);
    } catch {
      return antwort(400, { ok: false, err: "form" });
    }
    try {
      const r = await konten.handle(body, ip);
      return antwort(r.status, r.json);
    } catch (e) {
      console.error("Konto-Speicher:", (e && e.name) || "Fehler", (e && e.message) || "");
      return antwort(503, { ok: false, err: "speicher" });
    }
  }

  return new Response("Nicht gefunden", { status: 404 });
};

// Vor einem Neustart (etwa bei einer neuen Fassung) alle Verbindungen sauber schließen:
// Die Spiele verbinden sich dann von selbst mit dem neuen Server.
onShutdown(() => {
  welt.stop();
  for (const s of getWebSockets()) {
    try { s.close(1012, "Server startet neu"); } catch { /* schon zu */ }
  }
});

export const config = {
  path: "/api/*",
  region: "fra",
};
