// cabal-api — ring pings and #webring feeds over Discord (Dec 5).
//
// Two things happen when a ring member adds a post in Cabal:
//  1. Ring ping (private): the ring's own Discord channel, set by the ring's
//     creator, gets "Jo posted about X. If you like it, share it in your own
//     words." This is for the ring's developers.
//  2. #webring feed (public, opt-in per server): every member can connect
//     their own server's #webring channel. A post marked Showcase appears in
//     every connected channel as the post itself (an embeddable link), so each
//     community sees a curated feed of similar and affiliated games.
// Webhook links live here on the Worker, never in a ring or a browser.
//
// Trust model. Every request is a Nostr-style event (BIP-340 Schnorr):
//  - The first setup for a ring must carry a proof signed by the ring's own
//    key and names an admin: the creator's personal member key. Later ring
//    settings (ping channel, member list, removed handles) need that key.
//  - Members are the keys on the admin's list. The first request from a key
//    locks it to the handle it used; a removed handle, or a key that first
//    used one, can't announce, and its #webring channel is dropped.
//  - Each member can only add or remove their own #webring channel.
//  - Messages are built here from fixed fields, never ping anyone, are
//    de-duplicated per post and rate-limited per ring.
// Storage: KV binding BRIDGE ("ring:<ringPub>"). Rate limit and de-dupe use
// the free Cache API, so announcing a post costs no KV writes.

import { verify, sha256, bytesToHex } from "../../src/nostr-schnorr.mjs";

export const KIND = 27393; // ephemeral range: a signed request, never published to relays
export const MAX_SKEW_S = 300;
export const MAX_MEMBERS = 50;
export const MAX_FEEDS = 20; // keeps one announcement well under the Worker's subrequest limit
export const RATE_PER_HOUR = 30;
const HEX64 = /^[0-9a-f]{64}$/;
const DISCORD_WEBHOOK = /^https:\/\/(?:discord\.com|discordapp\.com|canary\.discord\.com|ptb\.discord\.com)\/api\/webhooks\/\d+\/[A-Za-z0-9._-]+\/?$/;
const DISCLOSURE = "Ring share: indie devs helping each other. Not paid promotion.";

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json", "access-control-allow-origin": "*" } });
const err = (message, status = 400) => json({ error: message }, status);
const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const isHttps = (u) => { try { return new URL(u).protocol === "https:"; } catch { return false; } };
const handleKey = (h) => String(h ?? "").trim().replace(/^@/, "").toLowerCase().slice(0, 60);
const cleanWebhook = (u) => (typeof u === "string" && DISCORD_WEBHOOK.test(u.trim()) ? u.trim().replace(/\/+$/, "") : null);

export async function eventId(ev) {
  return bytesToHex(await sha256(JSON.stringify([0, ev.pubkey, ev.created_at, ev.kind, ev.tags, ev.content])));
}

/** Verify a signed request event: shape, id, signature, kind, action tag, freshness. Returns parsed content or null. */
export async function verifyRequest(ev, action, nowS = Math.floor(Date.now() / 1000)) {
  try {
    if (!ev || typeof ev !== "object" || ev.kind !== KIND) return null;
    if (!HEX64.test(ev.pubkey ?? "") || !HEX64.test(ev.id ?? "") || !/^[0-9a-f]{128}$/.test(ev.sig ?? "")) return null;
    if (!Number.isInteger(ev.created_at) || Math.abs(nowS - ev.created_at) > MAX_SKEW_S) return null;
    if (!Array.isArray(ev.tags) || !ev.tags.some((t) => t[0] === "cabal-bridge" && t[1] === action)) return null;
    if ((await eventId(ev)) !== ev.id) return null;
    if (!(await verify(ev.sig, ev.id, ev.pubkey))) return null;
    const content = JSON.parse(ev.content);
    return content && typeof content === "object" ? content : null;
  } catch {
    return null;
  }
}

const ringKey = (ringPub) => `ring:${ringPub}`;
async function loadRing(kv, ringPub) {
  try {
    const v = await kv.get(ringKey(ringPub));
    if (!v) return null;
    const cfg = JSON.parse(v);
    cfg.members ??= []; cfg.removed ??= []; cfg.seen ??= {}; cfg.feeds ??= {};
    return cfg;
  } catch {
    return null;
  }
}
const saveRing = (kv, ringPub, cfg) => kv.put(ringKey(ringPub), JSON.stringify(cfg));

async function firstUse(cache, key, ttlS) {
  if (!cache) return true;
  const req = new Request(`https://cabal-api.cache/${key}`);
  if (await cache.match(req)) return false;
  await cache.put(req, new Response("1", { headers: { "cache-control": `max-age=${ttlS}` } }));
  return true;
}
async function underRate(cache, ringPub, nowS) {
  if (!cache) return true;
  const req = new Request(`https://cabal-api.cache/rate/${ringPub}/${Math.floor(nowS / 3600)}`);
  const hit = await cache.match(req);
  const n = hit ? Number(await hit.text()) || 0 : 0;
  if (n >= RATE_PER_HOUR) return false;
  await cache.put(req, new Response(String(n + 1), { headers: { "cache-control": "max-age=3700" } }));
  return true;
}

const cleanMembers = (list) => [...new Set((Array.isArray(list) ? list : []).filter((k) => HEX64.test(k ?? "")))].slice(0, MAX_MEMBERS);
const isMember = (cfg, pub) => pub === cfg.admin || cfg.members.includes(pub);
const isRemoved = (cfg, pub, claimed = "") => cfg.removed.includes(handleKey(claimed)) || (cfg.seen[pub] && cfg.removed.includes(cfg.seen[pub]));

/** Lock a key to the first handle it used. Returns an error string, or null. Mutates cfg.seen. */
function lockHandle(cfg, pub, claimed) {
  const h = handleKey(claimed);
  const first = cfg.seen[pub];
  if (first && h && first !== h) return "This key already speaks for another name in this ring.";
  if (!first && h) cfg.seen[pub] = h;
  return null;
}

/** Drop #webring channels whose owner left the member list or was removed. */
function pruneFeeds(cfg) {
  for (const pub of Object.keys(cfg.feeds)) {
    if (!isMember(cfg, pub) || isRemoved(cfg, pub)) delete cfg.feeds[pub];
  }
}

/**
 * POST /bridge/setup — ring settings (creator only after the first setup).
 * body: { event (admin member key, action "setup"), proof? (ring key, action "claim") }
 * content: { ring, title, members?: [pubkeys], removed?: [handles], ping?: url|null }
 */
export async function handleSetup(body, env, { now = Date.now() } = {}) {
  const nowS = Math.floor(now / 1000);
  const c = await verifyRequest(body?.event, "setup", nowS);
  if (!c || !HEX64.test(c.ring ?? "")) return err("That request isn't signed correctly. Reload Cabal and try again.", 401);
  const existing = await loadRing(env.BRIDGE, c.ring);
  if (existing) {
    if (existing.admin !== body.event.pubkey) return err("Only the ring's creator can change these settings.", 403);
  } else {
    const p = await verifyRequest(body?.proof, "claim", nowS);
    if (!p || body.proof.pubkey !== c.ring || p.admin !== body.event.pubkey) return err("Cabal couldn't prove you're in this ring. Open the ring from its invite link and try again.", 403);
  }
  const cfg = existing ?? { admin: body.event.pubkey, ping: null, members: [], removed: [], seen: {}, feeds: {}, title: "" };
  cfg.title = clip(c.title, 80) || cfg.title || "your ring";
  if (Array.isArray(c.members)) cfg.members = cleanMembers(c.members);
  if (Array.isArray(c.removed)) cfg.removed = [...new Set(c.removed.map(handleKey).filter(Boolean))].slice(0, 200);
  if (c.ping === null) cfg.ping = null;
  else if (c.ping !== undefined) {
    const hook = cleanWebhook(c.ping);
    if (!hook) return err("That isn't a Discord webhook link. Copy it from the channel's Integrations → Webhooks.");
    cfg.ping = hook;
  }
  pruneFeeds(cfg);
  cfg.updatedAt = new Date(now).toISOString();
  await saveRing(env.BRIDGE, c.ring, cfg);
  return json(statusOf(cfg, body.event.pubkey));
}

/**
 * POST /bridge/feed — a member connects (or removes) their own server's #webring channel.
 * content: { ring, handle, webhook: url|null, label }
 */
export async function handleFeed(body, env, { now = Date.now() } = {}) {
  const c = await verifyRequest(body?.event, "feed", Math.floor(now / 1000));
  if (!c || !HEX64.test(c.ring ?? "")) return err("That request isn't signed correctly.", 401);
  const cfg = await loadRing(env.BRIDGE, c.ring);
  if (!cfg) return err("This ring hasn't turned on Discord yet. Ask its creator to open the ring page once.", 404);
  const who = body.event.pubkey;
  if (!isMember(cfg, who)) return err("Only ring members can connect a #webring channel. If you just joined, ask the ring's creator to open the ring page once.", 403);
  const lock = lockHandle(cfg, who, c.handle);
  if (lock) return err(lock, 403);
  if (isRemoved(cfg, who, c.handle)) return err("You were removed from this ring.", 403);
  if (c.webhook === null) {
    delete cfg.feeds[who];
  } else {
    const hook = cleanWebhook(c.webhook);
    if (!hook) return err("That isn't a Discord webhook link. Copy it from your #webring channel's Integrations → Webhooks.");
    if (!cfg.feeds[who] && Object.keys(cfg.feeds).length >= MAX_FEEDS) return err(`This ring already feeds ${MAX_FEEDS} channels.`, 409);
    cfg.feeds[who] = { webhook: hook, label: clip(c.label, 60) || "#webring", at: new Date(now).toISOString() };
  }
  await saveRing(env.BRIDGE, c.ring, cfg);
  return json(statusOf(cfg, who));
}

const statusOf = (cfg, me = "") => ({
  connected: Boolean(cfg),
  ping: Boolean(cfg?.ping),
  feeds: cfg ? Object.keys(cfg.feeds).length : 0,
  myFeed: cfg && me && cfg.feeds[me] ? cfg.feeds[me].label : null,
  members: cfg?.members?.length ?? 0,
});

/** GET /bridge/status?ring=<pub>[&me=<pub>] — public: what's connected, never the webhooks. */
export async function handleStatus(url, env) {
  const q = new URL(url).searchParams;
  const ring = q.get("ring") ?? "", me = q.get("me") ?? "";
  if (!HEX64.test(ring)) return err("Add ?ring=<ring public key>.");
  return json(statusOf(await loadRing(env.BRIDGE, ring), HEX64.test(me) ? me : ""));
}

const isX = (url) => { try { return /^(?:www\.|mobile\.)?(?:x|twitter)\.com$/i.test(new URL(url).hostname); } catch { return false; } };

/** X links embed poorly in Discord; fixupx.com gives a proper tweet embed. Others are kept. */
export function embedUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return null;
    if (/^(?:www\.|mobile\.)?(?:x|twitter)\.com$/i.test(u.hostname)) { u.hostname = "fixupx.com"; u.search = ""; }
    return u.toString();
  } catch {
    return null;
  }
}

/** The fixed messages for a post. */
export function messagesFor(cfg, p) {
  const who = clip(p.author, 60) || "A ring member";
  const game = clip(p.game, 80) || cfg.title || "their game";
  const text = clip(p.text, 280);
  const url = isHttps(p.url) ? p.url : null;
  return {
    // Private ring ping: for the ring's developers.
    ping: {
      allowed_mentions: { parse: [] },
      embeds: [{
        title: `${who} posted about ${game}`.slice(0, 250),
        ...(url ? { url } : {}),
        description: [text ? `“${text}”` : "", "If you like it, share it in your own words."].filter(Boolean).join("\n\n"),
        footer: { text: `${cfg.title} · ${DISCLOSURE}`.slice(0, 2000) },
      }],
    },
    // Public #webring feed: the post itself (Discord embeds the link), one
    // line of context that also discloses the ring. For X, the embed goes
    // through fixupx, and "Open on X" keeps the member's own share link
    // (with X's ?s=…&t=… share parameters) for anyone who clicks through.
    // The <…> stops Discord from adding a second, poorer embed for it.
    feed: url ? {
      allowed_mentions: { parse: [] },
      content: [
        `**${game.replace(/[*_~`|>[\]]/g, "")}** · from the ${cfg.title.replace(/[*_~`|>[\]]/g, "")} webring${isX(url) ? ` · [Open on X](<${url.replace(/[<>()\s]/g, "")}>)` : ""}`,
        embedUrl(url),
      ].join("\n").slice(0, 2000),
    } : null,
  };
}

/**
 * POST /bridge/notify — a member announces their new post.
 * content: { ring, postId, author, text, url, game, showcase }
 */
export async function handleNotify(body, env, { now = Date.now(), fetchImpl = fetch, cache = globalThis.caches?.default } = {}) {
  const nowS = Math.floor(now / 1000);
  const c = await verifyRequest(body?.event, "notify", nowS);
  if (!c || !HEX64.test(c.ring ?? "") || !/^[A-Za-z0-9_-]{1,64}$/.test(c.postId ?? "")) return err("That request isn't signed correctly.", 401);
  const cfg = await loadRing(env.BRIDGE, c.ring);
  const feeds = cfg ? Object.values(cfg.feeds) : [];
  if (!cfg || (!cfg.ping && !(c.showcase && feeds.length))) return json({ sent: [], reason: "not-connected" });
  const who = body.event.pubkey;
  if (!isMember(cfg, who)) return err("Only ring members can announce posts.", 403);
  const hadSeen = Boolean(cfg.seen[who]);
  const lock = lockHandle(cfg, who, c.author);
  if (lock) return err(lock, 403);
  if (isRemoved(cfg, who, c.author)) return err("This member was removed from the ring.", 403);
  if (!hadSeen && cfg.seen[who]) await saveRing(env.BRIDGE, c.ring, cfg);
  if (!(await firstUse(cache, `notified/${c.ring}/${c.postId}`, 7 * 86400))) return json({ sent: [], reason: "already-announced" });
  if (!(await underRate(cache, c.ring, nowS))) return err("This ring has sent a lot of posts this hour. Try again later.", 429);
  const m = messagesFor(cfg, c);
  const post = async (hook, payload) => {
    try { const r = await fetchImpl(hook, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }); return r.ok; } catch { return false; }
  };
  const sent = [];
  if (cfg.ping && (await post(cfg.ping, m.ping))) sent.push("ping");
  if (c.showcase && m.feed) {
    const ok = await Promise.all(feeds.map((f) => post(f.webhook, m.feed)));
    const n = ok.filter(Boolean).length;
    if (n) sent.push(`webring:${n}`);
  }
  return json({ sent });
}

/** POST /bridge/forget — the ring was deleted: drop its settings, pings and #webring channels. Creator only. */
export async function handleForget(body, env, { now = Date.now() } = {}) {
  const c = await verifyRequest(body?.event, "forget", Math.floor(now / 1000));
  if (!c || !HEX64.test(c.ring ?? "")) return err("That request isn't signed correctly.", 401);
  const cfg = await loadRing(env.BRIDGE, c.ring);
  if (!cfg) return json({ forgotten: false });
  if (cfg.admin !== body.event.pubkey) return err("Only the ring's creator can do that.", 403);
  await env.BRIDGE.delete(ringKey(c.ring));
  return json({ forgotten: true });
}

/** Route /bridge/*. Returns null when the path isn't ours. */
export async function routeBridge(request, env, opts = {}) {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith("/bridge/")) return null;
  if (!env.BRIDGE) return err("Discord features aren't set up on this server yet.", 503);
  if (pathname === "/bridge/status" && request.method === "GET") return handleStatus(request.url, env);
  if (request.method !== "POST") return err("Not found", 404);
  let body;
  try { body = await request.json(); } catch { return err("Send JSON."); }
  if (pathname === "/bridge/setup") return handleSetup(body, env, opts);
  if (pathname === "/bridge/feed") return handleFeed(body, env, opts);
  if (pathname === "/bridge/notify") return handleNotify(body, env, opts);
  if (pathname === "/bridge/forget") return handleForget(body, env, opts);
  return err("Not found", 404);
}
