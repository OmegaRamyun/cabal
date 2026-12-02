import { test } from "node:test";
import assert from "node:assert/strict";
import * as n from "../src/notify.mjs";

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const me = { handle: "@me" };
const post = (id, author, extra = {}) => ({ id, author, text: `post ${id}`, assists: [], ...extra });
const ring = (id, posts, extra = {}) => ({ id, title: id, game: { name: `Game ${id}` }, posts, ...extra });

test("a ring seen for the first time is primed silently", () => {
  const st = { primed: new Set(), seen: new Set() };
  assert.deepEqual(n.collectNew([ring("r1", [post("p1", "@jo"), post("p2", "@al")])], me, st), []);
  assert.ok(st.primed.has("r1"));
  const fresh = n.collectNew([ring("r1", [post("p1", "@jo"), post("p2", "@al"), post("p3", "@jo")])], me, st);
  assert.deepEqual(fresh.map((x) => x.post.id), ["p3"]);
  assert.deepEqual(n.collectNew([ring("r1", [post("p3", "@jo")])], me, st), [], "never twice");
});

test("my own posts and other people's shares of others' posts stay quiet", () => {
  const st = { primed: new Set(["r1"]), seen: new Set() };
  const fresh = n.collectNew([ring("r1", [
    post("mine", "@Me", { assists: [{ handle: "@jo" }, { handle: "@me" }] }),
    post("theirs", "@al", { assists: [{ handle: "@jo" }] }),
  ])], me, st);
  assert.deepEqual(fresh.map((x) => `${x.kind}:${x.post.id}:${x.assist?.handle ?? ""}`), ["share:mine:@jo", "post:theirs:"]);
});

test("demo rings never notify; the ring on screen is marked seen quietly", () => {
  const st = { primed: new Set(["r1", "d1"]), seen: new Set() };
  assert.deepEqual(n.collectNew([ring("d1", [post("p1", "@jo")], { demo: true }), ring("r1", [post("p1", "@jo")])], me, st, { quietRingId: "r1" }), []);
  assert.ok(st.seen.has("r1:p:p1"));
});

test("messages: one per item, summary past 3", () => {
  const items = [1, 2].map((i) => ({ kind: "post", key: `k${i}`, ring: ring("r1", []), post: post(`p${i}`, "@jo", { authorName: "Jo" }) }));
  const m = n.messagesFor(items);
  assert.equal(m.length, 2);
  assert.equal(m[0].title, "New post in Game r1");
  assert.match(m[0].body, /^Jo: post p1/);
  const many = n.messagesFor([...items, ...items, { kind: "share", key: "s", ring: ring("r2", []), post: post("x", "@me"), assist: { handle: "@al" } }]);
  assert.deepEqual([many.length, many[0].title, many[0].ringId], [1, "5 new updates in 2 rings", null]);
});

test("seen state and settings persist per browser; default on", () => {
  const s = mem();
  assert.equal(n.loadSettings(s).on, true);
  n.saveSettings(s, { on: false });
  assert.equal(n.loadSettings(s).on, false);
  n.saveSeen(s, { primed: new Set(["r1"]), seen: new Set(["r1:p:a"]) });
  const back = n.loadSeen(s);
  assert.ok(back.primed.has("r1") && back.seen.has("r1:p:a"));
});

test("watcher: syncs, then toasts only what arrived after start", async () => {
  const s = mem();
  let rings = [ring("r1", [post("p1", "@jo")])];
  const toasts = [];
  const doc = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} };
  const w = n.startWatcher({
    getRings: () => rings, getMe: () => me, storage: s, doc, intervalMs: 1e9,
    syncAll: async () => { rings = [ring("r1", [post("p1", "@jo"), post("p2", "@jo", { authorName: "Jo" })])]; },
    toast: (t) => toasts.push(t),
  });
  await w.tick();
  w.stop();
  assert.deepEqual(toasts, ["New post in Game r1: Jo: post p2"]);
  n.saveSettings(s, { on: false });
  await w.tick();
  assert.equal(toasts.length, 1, "off means no sync and no toasts");
});
