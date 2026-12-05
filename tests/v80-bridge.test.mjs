// Chat notification bridge on the cabal-api Worker (Dec 5).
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
const ring = keys(), admin = keys(), member = keys(), outsider = keys();
const HOOK = "https://discord.com/api/webhooks/123456789/abcDEF_x";
const body = async (r) => ({ status: r.status, ...(await r.json()) });

async function connected(env, extra = {}) {
  const event = await signed(admin.sk, "setup", { ring: ring.pk, title: "Launch ring", members: [admin.pk, member.pk], discord: HOOK, ...extra });
  const proof = await signed(ring.sk, "claim", { admin: admin.pk });
  return body(await B.handleSetup({ event, proof }, env, { now: NOW }));
}

test("first setup needs proof signed by the ring's own key", async () => {
  const env = { BRIDGE: kvMem() };
  const event = await signed(admin.sk, "setup", { ring: ring.pk, title: "R", members: [], discord: HOOK });
  assert.equal((await B.handleSetup({ event }, env, { now: NOW })).status, 403, "no proof");
  const fake = await signed(outsider.sk, "claim", { admin: admin.pk });
  assert.equal((await B.handleSetup({ event, proof: fake }, env, { now: NOW })).status, 403, "proof from the wrong key");
  const r = await connected(env);
  assert.deepEqual([r.status, r.discord, r.members], [200, true, 2]);
  assert.equal(JSON.parse(env.BRIDGE.m.get(`ring:${ring.pk}`)).admin, admin.pk);
});

test("after setup only the admin can change it; bad webhooks and stale requests are refused", async () => {
  const env = { BRIDGE: kvMem() };
  await connected(env);
  const byMember = await signed(member.sk, "setup", { ring: ring.pk, discord: null });
  assert.equal((await B.handleSetup({ event: byMember }, env, { now: NOW })).status, 403);
  const bad = await signed(admin.sk, "setup", { ring: ring.pk, discord: "https://evil.example/hook" });
  assert.equal((await B.handleSetup({ event: bad }, env, { now: NOW })).status, 400);
  const stale = await signed(admin.sk, "setup", { ring: ring.pk, discord: null }, nowS - 3600);
  assert.equal((await B.handleSetup({ event: stale }, env, { now: NOW })).status, 401);
  const tampered = await signed(admin.sk, "setup", { ring: ring.pk, discord: null });
  tampered.content = JSON.stringify({ ring: ring.pk, discord: HOOK.replace("abc", "zzz") });
  assert.equal((await B.handleSetup({ event: tampered }, env, { now: NOW })).status, 401);
});

test("members announce once per post; outsiders and removed members can't", async () => {
  const env = { BRIDGE: kvMem() };
  await connected(env);
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push([url, JSON.parse(init.body)]); return new Response("{}"); };
  const cache = cacheMem();
  const post = { ring: ring.pk, postId: "pst_abc12345", author: "@jo", text: "Trailer is up <b>", url: "https://bsky.app/profile/jo/post/1", game: "Brass Orchard" };
  const r1 = await body(await B.handleNotify({ event: await signed(member.sk, "notify", post) }, env, { now: NOW, fetchImpl, cache }));
  assert.deepEqual(r1.sent, ["discord"]);
  assert.equal(calls[0][0], HOOK);
  assert.equal(calls[0][1].embeds[0].title, "@jo posted about Brass Orchard");
  assert.deepEqual(calls[0][1].allowed_mentions, { parse: [] }, "never pings anyone");
  const again = await body(await B.handleNotify({ event: await signed(member.sk, "notify", post) }, env, { now: NOW, fetchImpl, cache }));
  assert.equal(again.reason, "already-announced");
  const out = await B.handleNotify({ event: await signed(outsider.sk, "notify", { ...post, postId: "pst_other001" }) }, env, { now: NOW, fetchImpl, cache });
  assert.equal(out.status, 403);
  // a key is locked to the handle it first used
  const renamed = await B.handleNotify({ event: await signed(member.sk, "notify", { ...post, postId: "pst_other003", author: "@someone_else" }) }, env, { now: NOW, fetchImpl, cache });
  assert.equal(renamed.status, 403);
  // the creator removes @jo in Cabal: their key can no longer announce, under any name
  await B.handleSetup({ event: await signed(admin.sk, "setup", { ring: ring.pk, removed: ["@Jo"] }) }, env, { now: NOW });
  const removed = await B.handleNotify({ event: await signed(member.sk, "notify", { ...post, postId: "pst_other002" }) }, env, { now: NOW, fetchImpl, cache });
  assert.equal(removed.status, 403);
  assert.equal(calls.length, 1);
});

test("notices are rate-limited per ring", async () => {
  const env = { BRIDGE: kvMem() };
  await connected(env);
  const cache = cacheMem();
  const fetchImpl = async () => new Response("{}");
  let last;
  for (let i = 0; i <= B.RATE_PER_HOUR; i++) {
    last = await B.handleNotify({ event: await signed(member.sk, "notify", { ring: ring.pk, postId: `pst_${String(i).padStart(8, "0")}`, author: "@jo", url: "https://x.com/jo/status/1" }) }, env, { now: NOW, fetchImpl, cache });
  }
  assert.equal(last.status, 429);
});

test("Telegram: admin gets a code, /link in the group connects it, wrong secret is refused", async () => {
  const env = { BRIDGE: kvMem(), TELEGRAM_BOT_TOKEN: "123:ABC", TELEGRAM_WEBHOOK_SECRET: "s3cret", TELEGRAM_BOT_USERNAME: "CabalRingBot" };
  await connected(env);
  const notAdmin = await B.handleTelegramCode({ event: await signed(member.sk, "telegram-code", { ring: ring.pk }) }, env, { now: NOW });
  assert.equal(notAdmin.status, 403);
  const { code, bot } = await (await B.handleTelegramCode({ event: await signed(admin.sk, "telegram-code", { ring: ring.pk }) }, env, { now: NOW })).json();
  assert.match(code, /^[A-Z2-9]{6}$/);
  assert.equal(bot, "CabalRingBot");
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push([url, JSON.parse(init.body)]); return new Response("{}"); };
  const update = { message: { text: `/link@CabalRingBot ${code}`, chat: { id: -1001234, title: "Indie Ring" } } };
  const wrong = new Request("https://api.test/telegram", { method: "POST", body: JSON.stringify(update), headers: { "x-telegram-bot-api-secret-token": "nope" } });
  assert.equal((await B.handleTelegram(wrong, env, { fetchImpl })).status, 403);
  const right = new Request("https://api.test/telegram", { method: "POST", body: JSON.stringify(update), headers: { "x-telegram-bot-api-secret-token": "s3cret" } });
  await B.handleTelegram(right, env, { fetchImpl });
  const cfg = JSON.parse(env.BRIDGE.m.get(`ring:${ring.pk}`));
  assert.deepEqual(cfg.telegram, { chatId: -1001234, title: "Indie Ring" });
  assert.match(sent[0][1].text, /Linked\. New posts in <b>Launch ring<\/b>/);
  assert.equal(env.BRIDGE.m.has(`tgcode:${code}`), false, "codes are single use");
  // a notice now goes to both chats, with the Telegram text HTML-escaped
  const r = await body(await B.handleNotify({ event: await signed(member.sk, "notify", { ring: ring.pk, postId: "pst_tg000001", author: "@jo", text: "a <script> b", url: "https://x.com/jo/status/2", game: "G" }) }, env, { now: NOW, fetchImpl, cache: cacheMem() }));
  assert.deepEqual(r.sent, ["discord", "telegram"]);
  const notice = sent.filter(([u]) => u === "https://api.telegram.org/bot123:ABC/sendMessage").at(-1)[1];
  assert.equal(notice.chat_id, -1001234);
  assert.match(notice.text, /a &lt;script&gt; b/, "Telegram text is HTML-escaped");
});

test("status is public but never reveals the webhook or chat id", async () => {
  const env = { BRIDGE: kvMem(), TELEGRAM_BOT_USERNAME: "CabalRingBot" };
  await connected(env);
  const r = await (await B.handleStatus(`https://api.test/bridge/status?ring=${ring.pk}`, env)).json();
  assert.deepEqual(r, { connected: true, discord: true, telegram: null, members: 2, telegramBot: "CabalRingBot" });
  assert.doesNotMatch(JSON.stringify(r), /webhooks|abcDEF/);
});
