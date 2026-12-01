import { test } from "node:test";
import assert from "node:assert/strict";
import * as w from "../src/webring.mjs";

const HOOK = "https://discord.com/api/webhooks/123456789/abcDEF_-x";
const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const ring = (id, extra = {}) => ({
  id, title: id, createdAt: "2026-11-01T00:00:00Z",
  game: { name: `Game ${id}`, links: { steam: "https://store.steampowered.com/app/1/X/" } },
  members: [{ handle: "@a" }, { handle: "@b" }],
  posts: [{ id: "pst_1", author: "@a", url: "https://bsky.app/profile/a/post/1", text: "Out now", createdAt: "2026-11-20T00:00:00Z" }],
  ...extra,
});
const res = (status, body = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test("webhookBase strips slash and query; rejects non-Discord", () => {
  assert.equal(w.webhookBase(HOOK + "/"), HOOK);
  assert.equal(w.webhookBase("https://evil.example/api/webhooks/1/x"), null);
});

test("addWebring validates, dedupes, caps", () => {
  let { list, error } = w.addWebring([], { label: "Indie", url: HOOK });
  assert.equal(error, null);
  assert.equal(list.length, 1);
  assert.match(list[0].id, /^wr_[a-z0-9]{8}$/);
  assert.ok(w.addWebring(list, { label: "x", url: HOOK }).error);
  assert.ok(w.addWebring([], { label: "x", url: "https://example.com" }).error);
});

test("load/save round-trip keeps only clean entries, local only", () => {
  const s = mem();
  const { list } = w.addWebring([], { label: "Indie", url: HOOK });
  w.saveWebrings(s, [...list, { id: "bad", url: HOOK }]);
  const back = w.loadWebrings(s);
  assert.equal(back.length, 1);
  assert.equal(back[0].url, HOOK);
  assert.equal(w.STORAGE_KEY, "cabal.v2.webrings");
});

test("ringsFor drops demo rings and honours picks", () => {
  const rings = [ring("r1"), ring("r2"), ring("d1", { demo: true })];
  assert.deepEqual(w.ringsFor({ ringIds: null }, rings).map((r) => r.id), ["r1", "r2"]);
  assert.deepEqual(w.ringsFor({ ringIds: ["r2", "d1"] }, rings).map((r) => r.id), ["r2"]);
});

test("boardPayload lists rings with counts, latest post and store link", () => {
  const p = w.boardPayload([ring("r1")], { now: Date.parse("2026-12-01T00:00:00Z") });
  const f = p.embeds[0].fields[0];
  assert.equal(f.name, "Game r1");
  assert.match(f.value, /2 devs · 1 post/);
  assert.match(f.value, /\[Latest post by @a\]\(https:\/\/bsky\.app/);
  assert.match(f.value, /\[Steam\]\(https:\/\/store\.steampowered\.com/);
  assert.match(p.embeds[0].footer.text, /Not paid promotion/);
});

test("boardPayload shows Kickstarter phase and caps at 25 rings", () => {
  const ks = ring("k", { game: { name: "KS", links: { kickstarter: "https://www.kickstarter.com/projects/me/ks" } }, window: { start: "2026-12-10T00:00:00Z", end: "2027-01-10T00:00:00Z" } });
  const p = w.boardPayload([ks], { now: Date.parse("2026-12-01T00:00:00Z") });
  assert.match(p.embeds[0].fields[0].value, /Kickstarter: Pre-launch · Launches in 9 days/);
  const many = Array.from({ length: 30 }, (_, i) => ring(`r${i}`));
  const big = w.boardPayload(many);
  assert.equal(big.embeds[0].fields.length, 25);
  assert.match(big.content, /5 more rings not shown/);
});

test("markdown in names can't break links", () => {
  const r = ring("r1");
  r.posts[0].author = "[evil](https://x.test)";
  assert.doesNotMatch(w.boardPayload([r]).embeds[0].fields[0].value, /x\.test/);
});

test("postCardPayload never writes copy for the reader", () => {
  const p = w.postCardPayload(ring("r1"), ring("r1").posts[0]);
  assert.equal(p.embeds[0].title, "@a posted about Game r1");
  assert.equal(p.embeds[0].url, "https://bsky.app/profile/a/post/1");
  assert.match(p.embeds[0].description, /your own words/);
});

test("publishBoard posts with ?wait=true, then edits in place", async () => {
  const calls = [];
  const f = async (url, init) => { calls.push([init.method, url]); return init.method === "POST" ? res(200, { id: "998877665544" }) : res(200); };
  const entry = { id: "wr_aaaaaaaa", url: HOOK, boardId: null, ringIds: null };
  const a = await w.publishBoard(entry, [ring("r1")], { fetchImpl: f });
  assert.deepEqual([a.ok, a.boardId, a.edited], [true, "998877665544", false]);
  assert.deepEqual(calls[0], ["POST", HOOK + "?wait=true"]);
  const b = await w.publishBoard({ ...entry, boardId: a.boardId }, [ring("r1")], { fetchImpl: f });
  assert.equal(b.edited, true);
  assert.deepEqual(calls[1], ["PATCH", `${HOOK}/messages/998877665544`]);
});

test("publishBoard reposts when the board message was deleted", async () => {
  const f = async (url, init) => (init.method === "PATCH" ? res(404) : res(200, { id: "111112222233" }));
  const r = await w.publishBoard({ id: "wr_aaaaaaaa", url: HOOK, boardId: "999990000011", ringIds: null }, [], { fetchImpl: f });
  assert.deepEqual([r.ok, r.boardId], [true, "111112222233"]);
});

test("updateBoard persists boardId; errors are plain English", async () => {
  const s = mem();
  const { list } = w.addWebring([], { label: "Indie", url: HOOK });
  w.saveWebrings(s, list);
  await w.updateBoard(s, list[0].id, [ring("r1")], { fetchImpl: async () => res(200, { id: "123451234512" }) });
  assert.equal(w.loadWebrings(s)[0].boardId, "123451234512");
  const bad = await w.sendCard(list[0], ring("r1"), ring("r1").posts[0], { fetchImpl: async () => res(429) });
  assert.match(bad.error, /slow down/);
});
