// V80c — Cabal's Cloudflare Worker. Routes:
//   GET /  (Upgrade: websocket)               → the relay (one Durable Object)
//   GET /  (Accept: application/nostr+json)   → NIP-11 relay info
//   GET /health                               → "ok"
//   anything else                             → a short plain-text page
// Later tasks add /tags (V80t, Steam/itch tag lookup) and /discord (V80u bot).

import { INFO } from "./core.mjs";
export { CabalRelay } from "./relay-do.mjs";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Accept", "Access-Control-Allow-Methods": "GET, OPTIONS" };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (url.pathname === "/" && request.headers.get("Upgrade") === "websocket") {
      // Every connection goes to the same object, so every client sees every event.
      return env.RELAY.get(env.RELAY.idFromName("main")).fetch(request);
    }
    if (url.pathname === "/" && (request.headers.get("Accept") ?? "").includes("application/nostr+json")) {
      return Response.json(INFO, { headers: { ...CORS, "Content-Type": "application/nostr+json" } });
    }
    if (url.pathname === "/health") return new Response("ok", { headers: CORS });
    return new Response("Cabal relay. Connect with a Nostr client over wss:// — this relay stores Cabal ring events only.\n", { headers: { ...CORS, "Content-Type": "text/plain; charset=utf-8" } });
  },
};
