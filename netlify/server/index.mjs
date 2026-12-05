// Chroniken von Eldoria – Server der gemeinsamen Welt (Netlify Server).
// /api/welt als WebSocket: Spieler verbinden sich hier. /api/welt als normale Anfrage: kurzer Zustandsbericht.
import { upgradeWebSocket, getWebSockets, onShutdown } from "@netlify/server";
import { createWorld } from "./welt.mjs";

const welt = createWorld();

export default async (req, context) => {
  const { pathname } = new URL(req.url);
  if (pathname !== "/api/welt") return new Response("Nicht gefunden", { status: 404 });

  if ((req.headers.get("upgrade") || "").toLowerCase() === "websocket") {
    const { socket, response } = upgradeWebSocket(req, { idleTimeout: 30 });
    const spieler = welt.join(socket, { ip: context && context.ip });
    socket.onmessage = (ev) => spieler.message(ev.data);
    socket.onclose = () => spieler.close();
    socket.onerror = () => spieler.close();
    return response;
  }

  return Response.json(welt.status(), { headers: { "cache-control": "no-store" } });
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
  path: "/api/welt",
  region: "fra",
};
