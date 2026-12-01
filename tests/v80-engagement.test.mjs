// V80i/j — engagement: Bluesky measured stats + self-reported numbers.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../src/engagement.mjs";
import * as nostr from "../src/nostr.mjs";

test("parseBlueskyUrl", () => {
  assert.deepEqual(E.parseBlueskyUrl("https://bsky.app/profile/dev.bsky.social/post/3kabc123"), { actor: "dev.bsky.social", rkey: "3kabc123" });
  assert.deepEqual(E.parseBlueskyUrl("https://bsky.app/profile/did:plc:xyz/post/3kq/"), { actor: "did:plc:xyz", rkey: "3kq" });
  assert.equal(E.parseBlueskyUrl("https://x.com/a/status/1"), null);
  assert.equal(E.parseBlueskyUrl("http://bsky.app/profile/a/post/b"), null);
  assert.equal(E.parseBlueskyUrl("nonsense"), null);
});

test("cleanStats: numbers only, known fields, commas ok, empty -> null", () => {
  assert.deepEqual(E.cleanStats({ likes: "1,204", views: 30000, junk: 5, replies: "" }, "2026-12-01T00:00:00Z"), { likes: 1204, views: 30000, at: "2026-12-01T00:00:00Z" });
  assert.equal(E.cleanStats({ likes: -3, views: "abc" }, "x"), null);
  assert.equal(E.cleanStats(null), null);
  assert.equal(E.cleanStats({ likes: 2.9 }, null).likes, 2);
});

test("totals keep measured and self-reported apart; measured wins per post", () => {
  const camp = { posts: [{ assists: [
    { handle: "@a", url: "https://bsky.app/profile/a/post/1", stats: { likes: 999 } },
    { handle: "@b", url: "https://x.com/b/status/2", stats: { likes: 10, views: 500 } },
    { handle: "@c" },
  ] }] };
  const measured = new Map([["https://bsky.app/profile/a/post/1", { likes: 4, reposts: 1, replies: 0 }]]);
  const t = E.ringTotals(camp, measured);
  assert.equal(t.assists, 3);
  assert.deepEqual(t.measured, { posts: 1, likes: 4, reposts: 1, replies: 0, views: 0 });
  assert.deepEqual(t.selfReported, { posts: 1, likes: 10, reposts: 0, replies: 0, views: 500 });
  assert.equal(E.totalsLine(t), "Bluesky (measured, 1 post): 4 likes · 1 repost. Self-reported (1 post): 500 views · 10 likes");
  assert.equal(E.totalsLine(E.ringTotals({ posts: [] })), "");
  assert.equal(E.statsLine({ likes: 0 }), "no engagement yet");
  assert.equal(E.statsLine({ views: 12500, likes: 1 }), "13k views · 1 like");
});

test("fetchBlueskyStats: resolves handles, batches getPosts, caches, fails soft", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes("resolveHandle")) return { ok: true, json: async () => ({ did: "did:plc:aaa" }) };
    if (url.includes("getPosts")) return { ok: true, json: async () => ({ posts: [{ uri: "at://did:plc:aaa/app.bsky.feed.post/r1", likeCount: 7, repostCount: 2, quoteCount: 1, replyCount: 3 }] }) };
    return { ok: false };
  };
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const url = "https://bsky.app/profile/dev.test/post/r1";
  const out = await E.fetchBlueskyStats([url, url, "https://x.com/a/status/1"], { fetchImpl, storage, now: 1000 });
  assert.deepEqual({ ...out.get(url), at: undefined }, { likes: 7, reposts: 3, replies: 3, source: "bluesky", at: undefined });
  assert.equal(calls.filter((c) => c.includes("getPosts")).length, 1);
  const again = await E.fetchBlueskyStats([url], { fetchImpl: () => { throw new Error("should use cache"); }, storage, now: 2000 });
  assert.equal(again.get(url).likes, 7, "served from cache");
  const down = await E.fetchBlueskyStats(["https://bsky.app/profile/x/post/y"], { fetchImpl: async () => { throw new Error("offline"); } });
  assert.equal(down.size, 0);
});

test("withAssistStats + self-reported stats survive the Nostr round trip", async () => {
  const camp = { id: "cmp_x", posts: [{ id: "pst_abc", assists: [{ handle: "@Me", contributedAt: "2026-12-01T00:00:00Z" }] }] };
  const updated = E.withAssistStats(camp, "pst_abc", "@me", { likes: "5", views: "40" }, "2026-12-01T01:00:00Z");
  assert.deepEqual(updated.posts[0].assists[0].stats, { likes: 5, views: 40, at: "2026-12-01T01:00:00Z" });
  assert.equal(camp.posts[0].assists[0].stats, undefined, "input untouched");
  assert.equal(E.withAssistStats(updated, "pst_abc", "@me", {}).posts[0].assists[0].stats, undefined, "clearing removes them");
  const pk = "a".repeat(64);
  const ev = nostr.encryptionEvent({ id: "cmp_x" }, { id: "pst_abc" }, updated.posts[0].assists[0], { campaignPubkey: pk });
  assert.deepEqual(JSON.parse(ev.content).stats, { likes: 5, views: 40, at: "2026-12-01T01:00:00Z" });
});
