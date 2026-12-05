// cabal-api — chat notification bridge (Dec 5).
//
// When a ring member adds a post in Cabal, the ring's Discord channel and/or
// Telegram group gets a short notice ("Jo posted about X — share it in your
// own words"). The chat secrets (Discord webhook URL; the Telegram bot token)
// live here on the Worker, never in a ring or a browser.
//
// Trust model. Every request is a Nostr-style event (BIP-340 Schnorr):
//  - The first setup for a ring must carry a proof signed by the ring's own
//    key (only people with the ring can connect it) and names an admin: the
//    creator's personal member key. Every later change must be signed by
//    that admin key.
//  - The admin keeps the list of member keys here, plus the handles removed
//    from the ring. A notice must be signed by a key on that list. The first
//    notice from a key locks it to the handle it used; a removed handle, or a
//    key that first spoke as one, can't announce.
//  - Notices are built here from fixed fields (author, short text, https
//    link), rate-limited per ring and de-duplicated per post, so the bridge
//    can't be used to post arbitrary messages.
// Storage: KV binding BRIDGE ("ring:<ringPub>", "tgcode:<code>"). Rate limit
// and de-dupe use the free Cache API (no KV writes per notice).

import { verify, sha256, bytesToHex } from "../../src/nostr-schnorr.mjs";

export const KIND = 27393; // ephemeral range: a signed request, never published to relays
export const MAX_SKEW_S = 300;
export const MAX_MEMBERS = 50;
export const RATE_PER_HOUR = 30;
const HEX64 = /^[0-9a-f]{64}$/;
const DISCORD_WEBHOOK = /^https:\/\/(?:discord\.com|discordapp\.com|canary\.discord\.com|ptb\.discord\.com)\/api\/webhooks\/\d+\/[A-Za-z0-9._-]+\/?$/;
const DISCLOSURE = "Ring share: indie devs helping each other. Not paid promotion.";

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json", "access-control-allow-origin": "*" } });
const err = (message, status = 400) => json({ error: message }, status);
const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const isHttps = (u) => { try { return new URL(u).protocol === "https:"; } catch { return false; } };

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
  try { const v = await kv.get(ringKey(ringPub)); return v ? JSON.parse(v) : null; } catch { return null; }
}
const saveRing = (kv, ringPub, cfg) => kv.put(ringKey(ringPub), JSON.stringify(cfg));

/** One-shot guard against replaying a signed request (event id), via the Cache API. */
async function firstUse(cache, key, ttlS) {
  if (!cache) return true;
  const req = new Request(`https://cabal-api.cache/${key}`);
  if (await cache.match(req)) return false;
  await cache.put(req, new Response("1", { headers: { "cache-control": `max-age=${ttlS}` } }));
  return true;
}
/** Approximate per-ring hourly counter (Cache API; free, eventually consistent). */
async function underRate(cache, ringPub, nowS) {
  if (!cache) return true;
  const req = new Request(`https://cabal-api.cache/rate/${ringPub}/${Math.floor(nowS / 3600)}`);
  const hit = await cache.match(req);
  const n = hit ? Number(await hit.text()) || 0 : 0;
  if (n >= RATE_PER_HOUR) return false;
  await cache.put(req, new Response(String(n + 1), { headers: { "cache-control": "max-age=3700" } }));
  return true;
}

const handleKey = (h) => String(h ?? "").trim().replace(/^@/, "").toLowerCase().slice(0, 60);
const cleanMembers = (list) => [...new Set((Array.isArray(list) ? list : []).filter((k) => HEX64.test(k ?? "")))].slice(0, MAX_MEMBERS);

/**
 * POST /bridge/setup — create or change a ring's bridge.
 * body: { event (signed by the admin member key, action "setup"), proof? (signed by the ring key, action "claim") }
 * event content: { ring, title, members: [pubkeys], discord?: url|null, telegram?: null }
 */
export async function handleSetup(body, env, { now = Date.now() } = {}) {
  const nowS = Math.floor(now / 1000);
  const c = await verifyRequest(body?.event, "setup", nowS);
  if (!c || !HEX64.test(c.ring ?? "")) return err("That request isn't signed correctly. Reload Cabal and try again.", 401);
  const existing = await loadRing(env.BRIDGE, c.ring);
  if (existing) {
    if (existing.admin !== body.event.pubkey) return err("Only the ring's creator can change its chat notifications.", 403);
  } else {
    const p = await verifyRequest(body?.proof, "claim", nowS);
    if (!p || body.proof.pubkey !== c.ring || p.admin !== body.event.pubkey) return err("Cabal couldn't prove you're in this ring. Open the ring from its invite link and try again.", 403);
  }
  const cfg = existing ?? { admin: body.event.pubkey, discord: null, telegram: null, members: [], removed: [], seen: {}, title: "" };
  cfg.removed ??= []; cfg.seen ??= {};
  cfg.title = clip(c.title, 80) || cfg.title || "your ring";
  if (Array.isArray(c.members)) cfg.members = cleanMembers(c.members);
  if (Array.isArray(c.removed)) cfg.removed = [...new Set(c.removed.map(handleKey).filter(Boolean))].slice(0, 200);
  if (c.discord === null) cfg.discord = null;
  else if (typeof c.discord === "string") {
    if (!DISCORD_WEBHOOK.test(c.discord.trim())) return err("That isn't a Discord webhook link. Copy it from the channel's Integrations → Webhooks.");
    cfg.discord = c.discord.trim().replace(/\/+$/, "");
  }
  if (c.telegram === null) cfg.telegram = null;
  cfg.updatedAt = new Date(now).toISOString();
  await saveRing(env.BRIDGE, c.ring, cfg);
  return json(statusOf(cfg));
}

const statusOf = (cfg) => ({
  connected: Boolean(cfg),
  discord: Boolean(cfg?.discord),
  telegram: cfg?.telegram ? { chat: cfg.telegram.title || "a Telegram group" } : null,
  members: cfg?.members?.length ?? 0,
});

/** GET /bridge/status?ring=<pub> — public: whether a ring is connected, never the secrets. */
export async function handleStatus(url, env) {
  const ring = new URL(url).searchParams.get("ring") ?? "";
  if (!HEX64.test(ring)) return err("Add ?ring=<ring public key>.");
  return json({ ...statusOf(await loadRing(env.BRIDGE, ring)), telegramBot: env.TELEGRAM_BOT_USERNAME || null });
}

/** POST /bridge/telegram-code — the admin gets a one-time code to send as "/link CODE" in the group. */
export async function handleTelegramCode(body, env, { now = Date.now(), rand = crypto.getRandomValues.bind(crypto) } = {}) {
  if (!env.TELEGRAM_BOT_TOKEN) return err("Telegram isn't set up on this server yet.", 503);
  const c = await verifyRequest(body?.event, "telegram-code", Math.floor(now / 1000));
  if (!c || !HEX64.test(c.ring ?? "")) return err("That request isn't signed correctly.", 401);
  const cfg = await loadRing(env.BRIDGE, c.ring);
  if (!cfg) return err("Connect the ring first.", 404);
  if (cfg.admin !== body.event.pubkey) return err("Only the ring's creator can link a Telegram group.", 403);
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const code = Array.from(rand(new Uint8Array(6)), (b) => A[b % A.length]).join("");
  await env.BRIDGE.put(`tgcode:${code}`, c.ring, { expirationTtl: 900 });
  return json({ code, bot: env.TELEGRAM_BOT_USERNAME || null, expiresInMinutes: 15 });
}

async function tgSend(env, chatId, html, fetchImpl) {
  return fetchImpl(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: html, parse_mode: "HTML", disable_web_page_preview: false }),
  });
}
const escHtml = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** POST /telegram — Telegram's webhook. Handles "/link CODE" in a group. */
export async function handleTelegram(request, env, { fetchImpl = fetch } = {}) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET) return new Response("Not configured", { status: 503 });
  if (request.headers.get("x-telegram-bot-api-secret-token") !== env.TELEGRAM_WEBHOOK_SECRET) return new Response("Forbidden", { status: 403 });
  let u;
  try { u = await request.json(); } catch { return new Response("ok"); }
  const msg = u?.message ?? u?.channel_post;
  const text = String(msg?.text ?? "");
  const m = text.match(/^\/link(?:@\w+)?\s+([A-Z0-9]{6})\b/i);
  if (!m || !msg?.chat?.id) return new Response("ok");
  const code = m[1].toUpperCase();
  const ring = await env.BRIDGE.get(`tgcode:${code}`);
  if (!ring) { await tgSend(env, msg.chat.id, "That code didn't work. It may have expired: get a new one in Cabal.", fetchImpl); return new Response("ok"); }
  const cfg = await loadRing(env.BRIDGE, ring);
  if (!cfg) return new Response("ok");
  cfg.telegram = { chatId: msg.chat.id, title: clip(msg.chat.title, 80) };
  await saveRing(env.BRIDGE, ring, cfg);
  await env.BRIDGE.delete(`tgcode:${code}`);
  await tgSend(env, msg.chat.id, `Linked. New posts in <b>${escHtml(cfg.title)}</b> will show up here.`, fetchImpl);
  return new Response("ok");
}

/** The fixed notice for a post, per chat. */
export function noticeFor(cfg, p) {
  const who = clip(p.author, 60) || "A ring member";
  const game = clip(p.game, 80) || cfg.title || "their game";
  const text = clip(p.text, 280);
  const url = isHttps(p.url) ? p.url : null;
  return {
    discord: {
      allowed_mentions: { parse: [] },
      embeds: [{
        title: `${who} posted about ${game}`.slice(0, 250),
        ...(url ? { url } : {}),
        description: [text ? `“${text}”` : "", "If you like it, share it in your own words."].filter(Boolean).join("\n\n"),
        footer: { text: `${cfg.title} · ${DISCLOSURE}`.slice(0, 2000) },
      }],
    },
    telegram: [
      `<b>${escHtml(who)}</b> posted about <b>${escHtml(game)}</b>`,
      text ? `“${escHtml(text)}”` : "",
      `${url ? `<a href="${escHtml(url)}">View post</a> · ` : ""}if you like it, share it in your own words.`,
    ].filter(Boolean).join("\n"),
  };
}

/**
 * POST /bridge/notify — a member announces their new post.
 * body: { event (signed by the member key, action "notify") }
 * event content: { ring, postId, author, text, url, game }
 */
export async function handleNotify(body, env, { now = Date.now(), fetchImpl = fetch, cache = globalThis.caches?.default } = {}) {
  const nowS = Math.floor(now / 1000);
  const c = await verifyRequest(body?.event, "notify", nowS);
  if (!c || !HEX64.test(c.ring ?? "") || !/^[A-Za-z0-9_-]{1,64}$/.test(c.postId ?? "")) return err("That request isn't signed correctly.", 401);
  const cfg = await loadRing(env.BRIDGE, c.ring);
  if (!cfg || (!cfg.discord && !cfg.telegram)) return json({ sent: [], reason: "not-connected" });
  const who = body.event.pubkey;
  if (who !== cfg.admin && !cfg.members.includes(who)) return err("Only ring members can announce posts.", 403);
  const claimed = handleKey(c.author);
  cfg.seen ??= {}; cfg.removed ??= [];
  const first = cfg.seen[who];
  if (first && claimed && first !== claimed) return err("This key already announced under another name.", 403);
  if (cfg.removed.includes(claimed) || (first && cfg.removed.includes(first))) return err("This member was removed from the ring.", 403);
  if (!first && claimed) { cfg.seen[who] = claimed; await saveRing(env.BRIDGE, c.ring, cfg); }
  if (!(await firstUse(cache, `notified/${c.ring}/${c.postId}`, 7 * 86400))) return json({ sent: [], reason: "already-announced" });
  if (!(await underRate(cache, c.ring, nowS))) return err("This ring has sent a lot of notices this hour. Try again later.", 429);
  const n = noticeFor(cfg, c);
  const sent = [];
  if (cfg.discord) {
    try { const r = await fetchImpl(cfg.discord, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(n.discord) }); if (r.ok) sent.push("discord"); } catch { /* next */ }
  }
  if (cfg.telegram && env.TELEGRAM_BOT_TOKEN) {
    try { const r = await tgSend(env, cfg.telegram.chatId, n.telegram, fetchImpl); if (r.ok) sent.push("telegram"); } catch { /* none */ }
  }
  return json({ sent });
}

/** Route /bridge/* and /telegram. Returns null when the path isn't ours. */
export async function routeBridge(request, env, opts = {}) {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith("/bridge/") && pathname !== "/telegram") return null;
  if (!env.BRIDGE) return err("Chat notifications aren't set up on this server yet.", 503);
  if (pathname === "/telegram" && request.method === "POST") return handleTelegram(request, env, opts);
  if (pathname === "/bridge/status" && request.method === "GET") return handleStatus(request.url, env);
  if (request.method !== "POST") return err("Not found", 404);
  let body;
  try { body = await request.json(); } catch { return err("Send JSON."); }
  if (pathname === "/bridge/setup") return handleSetup(body, env, opts);
  if (pathname === "/bridge/telegram-code") return handleTelegramCode(body, env, opts);
  if (pathname === "/bridge/notify") return handleNotify(body, env, opts);
  return err("Not found", 404);
}
