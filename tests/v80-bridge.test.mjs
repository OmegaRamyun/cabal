// Ring pings and #webring feeds on the cabal-api Worker (Dec 5).
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateSecretKey, getPublicKey, sign } from "../src/nostr-schnorr.mjs";
import * as B from "../api/src/bridge.js";

const kvMem = () => { const m = new Map(); return { m, get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } }; };
const cacheMem = () => { const m = new Map(); return { match: async (r) => (m.has(r.url) ? new Response(m.get(r.url)) : undefined), put: async (r, res) => { m.set(r.url, await res.text()); } }; };
const NOW = Date.parse("2026-12-05T12:00:00Z");
const nowS = Math.floor(NOW / 1000);

async function signed(sk, action, content, created_at = nowS) {
  const ev = { pubkey: getPublicKey(sk), created_at, kind: B.KIND, tags: [["cabal-bridge", action]], content: JSON.stringify(content) };
  ev.id = await B.eventId(ev);
  ev.sig = await sign(ev.id, sk);
  return ev;
}
const keys = () => { const sk = generateSecretKey(); return { sk, pk: getPublicKey(sk) }; };
const ring = keys(), admin = keys(), jo = keys(), al = keys(), outsider = keys();
const PING = "https://discord.com/api/webhooks/1/ringping";
const FEED_JO = "https://discord.com/api/webhooks/2/jofeed";
const FEED_AL = "https://discord.com/api/webhooks/3/alfeed";
const body = async (r) => ({ status: r.status, ...(await r.json()) });

async function connected(env, extra = {}) {
  const event = await signed(admin.sk, "setup", { ring: ring.pk, title: "Farming", members: [admin.pk, jo.pk, al.pk], ping: PING, ...extra });
  const proof = await signed(ring.sk, "claim", { admin: admin.pk });
  return body(await B.handleSetup({ event, proof }, env, { now: NOW }));
}
const feed = async (env, who, handle, webhook, label = "#webring") =>
  B.handleFeed({ event: await signed(who.sk, "feed", { ring: ring.pk, handle, webhook, label }) }, env, { now: NOW });
const recorder = () => { const calls = []; return { calls, fetchImpl: async (url, init) => { calls.push([url, JSON.parse(init.body)]); return new Response("{}"); } }; };
const post = (extra = {}) => ({ ring: ring.pk, postId: "pst_abc12345", author: "@jo", text: "Brass Orchard in 3 words: cozy, brassy, haunted", url: "https://x.com/jo/status/123?s=20", game: "Brass Orchard", showcase: true, ...extra });

test("first setup needs proof signed by the ring's own key; later changes need the creator", async () => {
  const env = { BRIDGE: kvMem() };
  const event = await signed(admin.sk, "setup", { ring: ring.pk, title: "R", members: [] });
  assert.equal((await B.handleSetup({ event }, env, { now: NOW })).status, 403, "no proof");
  const r = await connected(env);
  assert.deepEqual([r.status, r.ping, r.members], [200, true, 3]);
  const byJo = await signed(jo.sk, "setup", { ring: ring.pk, ping: null });
  assert.equal((await B.handleSetup({ event: byJo }, env, { now: NOW })).status, 403);
  const stale = await signed(admin.sk, "setup", { ring: ring.pk, ping: null }, nowS - 3600);
  assert.equal((await B.handleSetup({ event: stale }, env, { now: NOW })).status, 401);
  const bad = await signed(admin.sk, "setup", { ring: ring.pk, ping: "https://evil.example/hook" });
  assert.equal((await B.handleSetup({ event: bad }, env, { now: NOW })).status, 400);
});

test("each member connects only their own #webring channel; outsiders can't", async () => {
  const env = { BRIDGE: kvMem() };
  await connected(env);
  const r = await body(await feed(env, jo, "@jo", FEED_JO, "#webring (Jo's server)"));
  assert.deepEqual([r.status, r.myFeed, r.feeds], [200, "#webring (Jo's server)", 1]);
  await feed(env, al, "@al", FEED_AL);
  assert.equal((await feed(env, outsider, "@x", FEED_JO)).status, 403);
  assert.equal((await feed(env, jo, "@jo", "https://evil.example/hook")).status, 400);
  const off = await body(await feed(env, jo, "@jo", null));
  assert.deepEqual([off.myFeed, off.feeds], [null, 1], "removing your channel leaves others alone");
});

test("a Showcase post lands in every #webring channel as an embeddable link; the ring ping goes to the devs", async () => {
  const env = { BRIDGE: kvMem() };
  await connected(env);
  await feed(env, jo, "@jo", FEED_JO);
  await feed(env, al, "@al", FEED_AL);
  const { calls, fetchImpl } = recorder();
  const r = await body(await B.handleNotify({ event: await signed(jo.sk, "notify", post()) }, env, { now: NOW, fetchImpl, cache: cacheMem() }));
  assert.deepEqual(r.sent, ["ping", "webring:2"]);
  const ping = calls.find(([u]) => u === PING)[1];
  assert.equal(ping.embeds[0].title, "@jo posted about Brass Orchard");
  const feedMsg = calls.find(([u]) => u === FEED_AL)[1];
  assert.equal(feedMsg.content,
    "**Brass Orchard** · from the Farming webring · [Open on X](<https://x.com/jo/status/123?s=20>)\nhttps://fixupx.com/jo/status/123",
    "the embed goes through fixupx; Open on X keeps the member's share link with its parameters");
  for (const [, p] of calls) assert.deepEqual(p.allowed_mentions, { parse: [] }, "never pings anyone");
});

test("a post without Showcase only pings the ring", async () => {
  const env = { BRIDGE: kvMem() };
  await connected(env);
  await feed(env, al, "@al", FEED_AL);
  const { calls, fetchImpl } = recorder();
  const r = await body(await B.handleNotify({ event: await signed(jo.sk, "notify", post({ showcase: false, text: "MY POST IS UP GO GO GO" })) }, env, { now: NOW, fetchImpl, cache: cacheMem() }));
  assert.deepEqual(r.sent, ["ping"]);
  assert.ok(calls.every(([u]) => u === PING));
});

test("once per post; keys locked to their first name; removed members lose announcing and their channel", async () => {
  const env = { BRIDGE: kvMem() };
  await connected(env);
  await feed(env, jo, "@jo", FEED_JO);
  await feed(env, al, "@al", FEED_AL);
  const { fetchImpl } = recorder();
  const cache = cacheMem();
  await B.handleNotify({ event: await signed(jo.sk, "notify", post()) }, env, { now: NOW, fetchImpl, cache });
  const again = await body(await B.handleNotify({ event: await signed(jo.sk, "notify", post()) }, env, { now: NOW, fetchImpl, cache }));
  assert.equal(again.reason, "already-announced");
  const renamed = await B.handleNotify({ event: await signed(jo.sk, "notify", post({ postId: "pst_x0000001", author: "@someone_else" })) }, env, { now: NOW, fetchImpl, cache });
  assert.equal(renamed.status, 403);
  await B.handleSetup({ event: await signed(admin.sk, "setup", { ring: ring.pk, removed: ["@Jo"] }) }, env, { now: NOW });
  const cfg = JSON.parse(env.BRIDGE.m.get(`ring:${ring.pk}`));
  assert.deepEqual(Object.keys(cfg.feeds), [al.pk], "the removed member's #webring channel is dropped");
  const removed = await B.handleNotify({ event: await signed(jo.sk, "notify", post({ postId: "pst_x0000002" })) }, env, { now: NOW, fetchImpl, cache });
  assert.equal(removed.status, 403);
  assert.equal((await feed(env, jo, "@jo", FEED_JO)).status, 403, "and can't reconnect it");
});

test("announcements are rate-limited per ring", async () => {
  const env = { BRIDGE: kvMem() };
  await connected(env);
  const cache = cacheMem();
  const fetchImpl = async () => new Response("{}");
  let last;
  for (let i = 0; i <= B.RATE_PER_HOUR; i++) {
    last = await B.handleNotify({ event: await signed(jo.sk, "notify", post({ postId: `pst_${String(i).padStart(8, "0")}`, showcase: false })) }, env, { now: NOW, fetchImpl, cache });
  }
  assert.equal(last.status, 429);
});

test("status is public but never reveals a webhook", async () => {
  const env = { BRIDGE: kvMem() };
  await connected(env);
  await feed(env, jo, "@jo", FEED_JO, "#webring");
  const r = await (await B.handleStatus(`https://api.test/bridge/status?ring=${ring.pk}&me=${jo.pk}`, env)).json();
  assert.deepEqual(r, { connected: true, ping: true, feeds: 1, myFeed: "#webring", members: 3 });
  assert.doesNotMatch(JSON.stringify(r), /webhooks|jofeed|ringping/);
});

test("embedUrl: X and Twitter become fixupx; Bluesky and others are kept; http is refused", () => {
  assert.equal(B.embedUrl("https://twitter.com/a/status/1"), "https://fixupx.com/a/status/1");
  assert.equal(B.embedUrl("https://mobile.x.com/a/status/1?t=x"), "https://fixupx.com/a/status/1");
  assert.equal(B.embedUrl("https://bsky.app/profile/a/post/1"), "https://bsky.app/profile/a/post/1");
  assert.equal(B.embedUrl("http://x.com/a/status/1"), null);
});

test("non-X posts embed as they are, with no Open on X link", async () => {
  const env = { BRIDGE: kvMem() };
  await connected(env);
  await feed(env, al, "@al", FEED_AL);
  const { calls, fetchImpl } = recorder();
  await B.handleNotify({ event: await signed(jo.sk, "notify", post({ url: "https://bsky.app/profile/jo/post/1" })) }, env, { now: NOW, fetchImpl, cache: cacheMem() });
  assert.equal(calls.find(([u]) => u === FEED_AL)[1].content, "**Brass Orchard** · from the Farming webring\nhttps://bsky.app/profile/jo/post/1");
});

test("a share link can't break out of the masked link", () => {
  const m = B.messagesFor({ title: "R" }, { author: "@jo", game: "G", url: "https://x.com/jo/status/1?s=46&t=a>b(c)" });
  assert.doesNotMatch(m.feed.content.split("\n")[0], /a>b|\(c\)/);
});


test("forget: only the creator can drop a deleted ring's settings", async () => {
  const env = { BRIDGE: kvMem() };
  await connected(env);
  const byJo = await B.handleForget({ event: await signed(jo.sk, "forget", { ring: ring.pk }) }, env, { now: NOW });
  assert.equal(byJo.status, 403);
  const ok = await (await B.handleForget({ event: await signed(admin.sk, "forget", { ring: ring.pk }) }, env, { now: NOW })).json();
  assert.equal(ok.forgotten, true);
  assert.equal(env.BRIDGE.m.has(`ring:${ring.pk}`), false);
});
