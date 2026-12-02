// cabal-api — a small Cloudflare Worker (free plan) for the Cabal app.
//   GET  /            health check
//   GET  /tags?url=   Steam/itch tags for a game link (CORS: the Cabal app only)
//   POST /discord     Discord interactions endpoint (the bot)
// Separate from the Nosflare relay Worker (cabal-relay): never reuse that name.

import { tagsFor } from "./tags.js";
import { handleInteraction } from "./bot.js";

export const ALLOWED_ORIGINS = ["https://cabal.cadecollinson64.workers.dev", "https://omegaramyun.github.io", "http://localhost:8787", "http://localhost:8000", "http://127.0.0.1:8000"];
const TAG_CACHE_SECONDS = 6 * 3600;

function cors(origin) {
  const h = { vary: "Origin" };
  if (ALLOWED_ORIGINS.includes(origin)) h["access-control-allow-origin"] = origin;
  return h;
}

export async function handleTags(request, { fetchImpl = fetch, cache = globalThis.caches?.default } = {}) {
  const origin = request.headers.get("origin") ?? "";
  const url = new URL(request.url).searchParams.get("url") ?? "";
  const headers = { "content-type": "application/json", ...cors(origin) };
  if (!url || url.length > 500) return new Response(JSON.stringify({ error: "Add ?url= with a Steam or itch.io game link." }), { status: 400, headers });
  // Cache by the game link only (not the origin), so repeat lookups don't hit Steam/itch.
  const key = new Request(`https://cabal-api.cache/tags?url=${encodeURIComponent(url)}`);
  let body = null;
  if (cache) { const hit = await cache.match(key); if (hit) body = await hit.text(); }
  if (!body) {
    const r = await tagsFor(url, { fetchImpl });
    body = JSON.stringify(r);
    if (cache && !r.error) await cache.put(key, new Response(body, { headers: { "cache-control": `max-age=${TAG_CACHE_SECONDS}` } }));
  }
  const status = JSON.parse(body).error ? 422 : 200;
  return new Response(body, { status, headers });
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { ...cors(request.headers.get("origin") ?? ""), "access-control-allow-methods": "GET", "access-control-max-age": "86400" } });
    }
    if (pathname === "/" && request.method === "GET") return new Response("cabal-api ok", { headers: { "content-type": "text/plain" } });
    if (pathname === "/tags" && request.method === "GET") return handleTags(request);
    if (pathname === "/discord" && request.method === "POST") {
      if (!env.DISCORD_PUBLIC_KEY) return new Response("Bot not configured", { status: 503 });
      return handleInteraction(request, env, { waitUntil: (p) => ctx.waitUntil(p) });
    }
    return new Response("Not found", { status: 404 });
  },
};
