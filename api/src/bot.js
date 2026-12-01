// cabal-api — Discord bot (HTTP interactions; no gateway, no always-on process).
//
// Commands (registered by scripts/register-commands.mjs):
//   /tags link            — a game's Steam/itch tags
//   /webring add link     — add your game to this server's webring
//   /webring list         — the server's webring
//   /webring remove link  — remove a game (whoever added it, or Manage Server)
//   /match link           — games in this server's webring that share tags with yours
// The bot only replies to commands a person typed. It never posts on its own,
// never DMs, never pings (allowed_mentions is always empty).
// State: one KV key per server, "guild:<id>", holding at most 100 games.

import { tagsFor, overlap, normTag } from "./tags.js";

export const MAX_GAMES = 100;
const MANAGE_GUILD = 0x20n;
const NO_PINGS = { parse: [] };

const hexToBytes = (hex) => {
  if (typeof hex !== "string" || !/^([0-9a-f]{2})+$/i.test(hex)) return null;
  return new Uint8Array(hex.match(/../g).map((h) => parseInt(h, 16)));
};

/** Verify Discord's Ed25519 request signature. */
export async function verifyDiscord(publicKeyHex, signatureHex, timestamp, body) {
  const key = hexToBytes(publicKeyHex), sig = hexToBytes(signatureHex);
  if (!key || !sig || !timestamp) return false;
  try {
    const k = await crypto.subtle.importKey("raw", key, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", k, sig, new TextEncoder().encode(timestamp + body));
  } catch {
    return false;
  }
}

const opt = (options, name) => (options ?? []).find((o) => o.name === name)?.value;
const sub = (data) => (data?.options?.[0]?.type === 1 ? data.options[0] : null);
const say = (content, extra = {}) => ({ content: String(content).slice(0, 2000), allowed_mentions: NO_PINGS, ...extra });
const tagLine = (tags, n = 8) => (tags.length ? tags.slice(0, n).join(", ") : "no tags");

export async function loadGuild(kv, guildId) {
  try { const v = JSON.parse((await kv.get(`guild:${guildId}`)) ?? "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}
const saveGuild = (kv, guildId, list) => kv.put(`guild:${guildId}`, JSON.stringify(list.slice(0, MAX_GAMES)));

/** Which command needs the slow path (fetching a store page) → deferred reply. */
export function isSlow(interaction) {
  const d = interaction?.data;
  return d?.name === "tags" || d?.name === "match" || (d?.name === "webring" && sub(d)?.name === "add");
}

/** Run a command; returns a Discord message object. */
export async function runCommand(interaction, { kv, fetchImpl = fetch } = {}) {
  const d = interaction?.data ?? {};
  const guildId = interaction?.guild_id;
  const userId = interaction?.member?.user?.id ?? interaction?.user?.id ?? "";

  if (d.name === "tags") {
    const r = await tagsFor(opt(d.options, "link"), { fetchImpl });
    if (r.error) return say(r.error, { flags: 64 });
    return say(`**${r.name || "That game"}** (${r.source}): ${tagLine(r.tags, 20)}`);
  }

  if (d.name !== "webring" && d.name !== "match") return say("I don't know that command.", { flags: 64 });
  if (!guildId) return say("Use this in a server, not in DMs.", { flags: 64 });
  if (!kv) return say("This bot's storage isn't set up yet (the WEBRING KV binding is missing).", { flags: 64 });
  const list = await loadGuild(kv, guildId);

  if (d.name === "match") {
    const r = await tagsFor(opt(d.options, "link"), { fetchImpl });
    if (r.error) return say(r.error, { flags: 64 });
    const ranked = list
      .filter((g) => g.url !== r.url)
      .map((g) => ({ g, score: overlap(r.tags, g.tags ?? []), shared: (g.tags ?? []).filter((t) => r.tags.includes(normTag(t))) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);
    if (!ranked.length) return say(`No games in this server's webring share tags with **${r.name || "that game"}** yet. Add yours with /webring add.`);
    return say(`Games here that share tags with **${r.name || "that game"}**:`, {
      embeds: [{ fields: ranked.map(({ g, score, shared }) => ({ name: `${g.name || g.url} · ${Math.round(score * 100)}% tag overlap`.slice(0, 256), value: `Shared: ${tagLine(shared, 6)}\n${g.url}`.slice(0, 1024) })) }],
    });
  }

  const s = sub(d);
  if (s?.name === "list") {
    if (!list.length) return say("This server's webring is empty. Add a game with /webring add.");
    const shown = list.slice(0, 25);
    return say(`**Webring: ${list.length} game${list.length === 1 ? "" : "s"}**${list.length > 25 ? " (newest 25 shown)" : ""}`, {
      embeds: [{ fields: shown.map((g) => ({ name: (g.name || g.url).slice(0, 256), value: `${tagLine(g.tags ?? [], 6)}\n${g.url}${g.note ? `\n${g.note}` : ""}\nAdded by <@${g.by}>`.slice(0, 1024) })) }],
    });
  }
  if (s?.name === "add") {
    if (list.length >= MAX_GAMES) return say(`This webring is full (${MAX_GAMES} games). Remove one first.`, { flags: 64 });
    const r = await tagsFor(opt(s.options, "link"), { fetchImpl });
    if (r.error) return say(r.error, { flags: 64 });
    if (list.some((g) => g.url === r.url)) return say(`**${r.name || r.url}** is already in this webring.`, { flags: 64 });
    const note = String(opt(s.options, "note") ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
    const entry = { url: r.url, name: r.name.slice(0, 100), tags: r.tags, source: r.source, note, by: userId, at: new Date().toISOString() };
    await saveGuild(kv, guildId, [entry, ...list]);
    return say(`Added **${entry.name || entry.url}** to the webring. Tags: ${tagLine(entry.tags)}`);
  }
  if (s?.name === "remove") {
    const link = String(opt(s.options, "link") ?? "").trim();
    const g = list.find((x) => x.url === link || x.url === link.replace(/\/+$/, "") || x.url === `${link.replace(/\/+$/, "")}/`);
    if (!g) return say("That link isn't in this webring. /webring list shows the exact links.", { flags: 64 });
    let perms = 0n;
    try { perms = BigInt(interaction?.member?.permissions ?? "0"); } catch { perms = 0n; }
    if (g.by !== userId && (perms & MANAGE_GUILD) === 0n) return say("Only whoever added it, or someone with Manage Server, can remove it.", { flags: 64 });
    await saveGuild(kv, guildId, list.filter((x) => x !== g));
    return say(`Removed **${g.name || g.url}** from the webring.`);
  }
  return say("Try /webring add, /webring list or /webring remove.", { flags: 64 });
}

/** Full interaction handler. `waitUntil` lets slow commands finish after a deferred reply. */
export async function handleInteraction(request, env, { waitUntil = (p) => p, fetchImpl = fetch } = {}) {
  const body = await request.text();
  const ok = await verifyDiscord(env.DISCORD_PUBLIC_KEY, request.headers.get("x-signature-ed25519"), request.headers.get("x-signature-timestamp"), body);
  if (!ok) return new Response("Bad signature", { status: 401 });
  let i;
  try { i = JSON.parse(body); } catch { return new Response("Bad JSON", { status: 400 }); }
  const json = (v) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
  if (i.type === 1) return json({ type: 1 }); // PING
  if (i.type !== 2) return json({ type: 4, data: say("Unsupported interaction.", { flags: 64 }) });
  const ctx = { kv: env.WEBRING, fetchImpl };
  if (!isSlow(i)) return json({ type: 4, data: await runCommand(i, ctx) });
  // Deferred: Discord wants an answer within 3 s; store pages can be slower.
  waitUntil((async () => {
    let msg;
    try { msg = await runCommand(i, ctx); } catch { msg = say("Something went wrong. Try again in a minute."); }
    await fetchImpl(`https://discord.com/api/v10/webhooks/${i.application_id}/${i.token}/messages/@original`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(msg),
    });
  })());
  return json({ type: 5 });
}

/** Slash command definitions (for scripts/register-commands.mjs). */
export const COMMANDS = [
  { name: "tags", description: "Show a game's Steam or itch.io tags", options: [{ type: 3, name: "link", description: "Steam or itch.io game link", required: true }] },
  { name: "match", description: "Find games in this server's webring that share tags with yours", dm_permission: false, options: [{ type: 3, name: "link", description: "Your Steam or itch.io game link", required: true }] },
  {
    name: "webring", description: "This server's game webring", dm_permission: false,
    options: [
      { type: 1, name: "add", description: "Add a game", options: [{ type: 3, name: "link", description: "Steam or itch.io game link", required: true }, { type: 3, name: "note", description: "One line about it (optional)", required: false, max_length: 140 }] },
      { type: 1, name: "list", description: "List the games" },
      { type: 1, name: "remove", description: "Remove a game", options: [{ type: 3, name: "link", description: "The game's link, as /webring list shows it", required: true }] },
    ],
  },
];
