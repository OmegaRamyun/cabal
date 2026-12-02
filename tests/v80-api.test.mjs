import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as tags from "../api/src/tags.js";
import * as bot from "../api/src/bot.js";
import worker, { handleTags } from "../api/src/index.js";

const fx = JSON.parse(readFileSync(new URL("./fixtures/steam-413150.json", import.meta.url)));
const jsonRes = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
const steamFetch = async (url) => (url.includes("GetItems") ? jsonRes(fx.getItems) : url.includes("GetTagList") ? jsonRes(fx.tagList) : jsonRes({}, 404));
const ITCH_HTML = `<html><head><meta property="og:title" content="Brass Orchard"></head><body><table><tr><td>Genre</td><td><a href="https://itch.io/games/genre-simulation">Simulation</a></td></tr>
<tr><td>Tags</td><td><a href="https://itch.io/games/tag-cozy">Cozy</a>, <a href="https://itch.io/games/tag-farming">Farming</a>, <a href="https://itch.io/games/tag-pixel-art">Pixel Art</a></td></tr></table></body></html>`;

test("store link parsing", () => {
  assert.equal(tags.steamAppId("https://store.steampowered.com/app/413150/Stardew_Valley/"), 413150);
  assert.equal(tags.steamAppId("https://evil.example/app/1/"), null);
  assert.equal(tags.itchGameUrl("https://Maker.itch.io/brass-orchard?x=1"), "https://maker.itch.io/brass-orchard");
  assert.equal(tags.itchGameUrl("https://itch.io/games"), null);
  assert.equal(tags.itchGameUrl("http://maker.itch.io/game"), null);
});

test("Steam official API (live fixture) gives weighted tag names", async () => {
  const r = await tags.tagsFor("https://store.steampowered.com/app/413150/", { fetchImpl: steamFetch });
  assert.equal(r.source, "steam");
  assert.equal(r.name, "Stardew Valley");
  assert.equal(r.tags[0], "farming sim");
  assert.ok(r.tags.includes("pixel graphics"));
  assert.ok(r.tags.length <= tags.MAX_TAGS);
});

test("Steam falls back to SteamSpy", async () => {
  const f = async (url) => (url.includes("steamspy") ? jsonRes({ name: "X", tags: { Roguelike: 50, Cozy: 90 } }) : jsonRes({}, 500));
  const r = await tags.tagsFor("https://store.steampowered.com/app/1/", { fetchImpl: f });
  assert.deepEqual([r.source, r.tags], ["steamspy", ["cozy", "roguelike"]]);
});

test("itch page tags", async () => {
  const r = await tags.tagsFor("https://maker.itch.io/brass-orchard", { fetchImpl: async () => new Response(ITCH_HTML) });
  assert.deepEqual([r.name, r.source, r.tags], ["Brass Orchard", "itch", ["simulation", "cozy", "farming", "pixel art"]]);
  assert.match((await tags.tagsFor("https://example.com")).error, /Steam store link/);
});

test("overlap is Jaccard on normalised tags", () => {
  assert.equal(tags.overlap(["Cozy", "Pixel Art"], ["cozy", "roguelike"]), 1 / 3);
  assert.equal(tags.overlap([], ["a"]), 0);
});

test("/tags: readable from any site (public data, no credentials), 422 on bad links", async () => {
  const ok = await handleTags(new Request("https://api.test/tags?url=https://store.steampowered.com/app/413150/", { headers: { origin: "https://cabal.omegaramyun.workers.dev" } }), { fetchImpl: steamFetch, cache: null });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("access-control-allow-origin"), "*");
  assert.equal(ok.headers.get("access-control-allow-credentials"), null);
  const bad = await handleTags(new Request("https://api.test/tags?url=https://example.com"), { cache: null });
  assert.equal(bad.status, 422);
  assert.equal(bad.headers.get("access-control-allow-origin"), "*", "errors are readable too, so the app can show them");
  const pre = await worker.fetch(new Request("https://api.test/tags", { method: "OPTIONS", headers: { origin: "https://anywhere.example" } }), {}, {});
  assert.equal(pre.headers.get("access-control-allow-origin"), "*");
});

test("worker never uses the relay's name", () => {
  const toml = readFileSync(new URL("../api/wrangler.toml", import.meta.url), "utf8");
  assert.match(toml, /^name = "cabal-api"$/m);
  assert.doesNotMatch(toml, /^name = "cabal-relay"/m);
});

// ---- Discord bot ----
const kvMem = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; };
const cmd = (name, options, { guild = "g1", user = "u1", perms = "0" } = {}) => ({ type: 2, application_id: "app", token: "tok", guild_id: guild, member: { user: { id: user }, permissions: perms }, data: { name, options } });
const subcmd = (name, options) => [{ type: 1, name, options }];
const itchFetch = async () => new Response(ITCH_HTML);
const both = async (url, init) => (String(url).includes("itch.io") ? itchFetch() : steamFetch(url, init));

test("/webring add, list, match, remove", async () => {
  const kv = kvMem();
  const add = await bot.runCommand(cmd("webring", subcmd("add", [{ name: "link", value: "https://maker.itch.io/brass-orchard" }, { name: "note", value: "cozy farm" }])), { kv, fetchImpl: both });
  assert.match(add.content, /Added \*\*Brass Orchard\*\*/);
  assert.deepEqual(add.allowed_mentions, { parse: [] });
  const dup = await bot.runCommand(cmd("webring", subcmd("add", [{ name: "link", value: "https://maker.itch.io/brass-orchard" }])), { kv, fetchImpl: both });
  assert.match(dup.content, /already/);
  const list = await bot.runCommand(cmd("webring", subcmd("list")), { kv });
  assert.match(list.content, /1 game/);
  assert.match(list.embeds[0].fields[0].value, /cozy farm/);
  const match = await bot.runCommand(cmd("match", [{ name: "link", value: "https://store.steampowered.com/app/413150/" }]), { kv, fetchImpl: both });
  assert.match(match.embeds[0].fields[0].name, /Brass Orchard · \d+% tag overlap/);
  const denied = await bot.runCommand(cmd("webring", subcmd("remove", [{ name: "link", value: "https://maker.itch.io/brass-orchard" }]), { user: "u2" }), { kv });
  assert.match(denied.content, /Only whoever added it/);
  const mod = await bot.runCommand(cmd("webring", subcmd("remove", [{ name: "link", value: "https://maker.itch.io/brass-orchard/" }]), { user: "u2", perms: String(0x20) }), { kv });
  assert.match(mod.content, /Removed/);
  assert.equal((await bot.loadGuild(kv, "g1")).length, 0);
});

test("bot refuses DMs and missing storage politely", async () => {
  assert.match((await bot.runCommand(cmd("webring", subcmd("list"), { guild: undefined }), { kv: kvMem() })).content, /server/);
  assert.match((await bot.runCommand(cmd("webring", subcmd("list")), {})).content, /KV/);
});

async function signed(keys, body) {
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", keys.privateKey, new TextEncoder().encode(ts + body)));
  const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  const pub = hex(new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey)));
  return { pub, req: new Request("https://api.test/discord", { method: "POST", body, headers: { "x-signature-ed25519": hex(sig), "x-signature-timestamp": ts } }) };
}

test("interactions: signature check, PING, deferred slow commands", async () => {
  const keys = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const ping = await signed(keys, JSON.stringify({ type: 1 }));
  const env = { DISCORD_PUBLIC_KEY: ping.pub, WEBRING: kvMem() };
  assert.deepEqual(await (await bot.handleInteraction(ping.req, env)).json(), { type: 1 });

  const forged = new Request("https://api.test/discord", { method: "POST", body: "{}", headers: { "x-signature-ed25519": "00".repeat(64), "x-signature-timestamp": "1" } });
  assert.equal((await bot.handleInteraction(forged, env)).status, 401);

  const patched = [];
  let pending;
  const slow = await signed(keys, JSON.stringify(cmd("tags", [{ name: "link", value: "https://store.steampowered.com/app/413150/" }])));
  const f = async (url, init) => { if (String(url).startsWith("https://discord.com/")) { patched.push([url, JSON.parse(init.body)]); return new Response("{}"); } return steamFetch(url, init); };
  const r = await bot.handleInteraction(slow.req, env, { waitUntil: (p) => { pending = p; }, fetchImpl: f });
  assert.deepEqual(await r.json(), { type: 5 });
  await pending;
  assert.equal(patched[0][0], "https://discord.com/api/v10/webhooks/app/tok/messages/@original");
  assert.match(patched[0][1].content, /Stardew Valley\*\* \(steam\): farming sim/);
});

test("worker routes: health, 404, bot off without a key", async () => {
  assert.equal(await (await worker.fetch(new Request("https://api.test/"), {}, {})).text(), "cabal-api ok");
  assert.equal((await worker.fetch(new Request("https://api.test/nope"), {}, {})).status, 404);
  assert.equal((await worker.fetch(new Request("https://api.test/discord", { method: "POST", body: "{}" }), {}, {})).status, 503);
});
