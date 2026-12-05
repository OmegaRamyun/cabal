// App <-> Worker, end to end in one process: register, feeds, announce, remove.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as bridge from "../src/bridge.mjs";
import worker from "../api/src/index.js";
import { generateCampaignKey } from "../src/nostr.mjs";
import { ensureMemberKeypair } from "../src/membership.mjs";

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const kv = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } }; };
const PING = "https://discord.com/api/webhooks/1/ping";
const JO_FEED = "https://discord.com/api/webhooks/2/jo";
const AL_FEED = "https://discord.com/api/webhooks/3/al";

test("creator registers; members connect their #webring channels; showcase posts fan out; removal locks out", async () => {
  const env = { BRIDGE: kv() };
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://discord.com/")) { sent.push([url, JSON.parse(init.body)]); return new Response("{}"); }
    throw new Error(`unexpected ${url}`);
  };
  const appFetch = (url, init) => worker.fetch(new Request(url, init), env, { waitUntil() {} });
  try {
    const { key } = generateCampaignKey();
    const creatorSt = mem(), joSt = mem(), alSt = mem();
    const ring = { id: "cmp_e2e00001", title: "Farming", key, game: { name: "Brass Orchard" }, members: [{ handle: "@me" }, { handle: "@jo" }, { handle: "@al" }], posts: [] };
    ring.memberPubkeys = [creatorSt, joSt, alSt].map((st) => ensureMemberKeypair(st, ring.id).pubkey);

    // The creator opening the ring page registers it (no button needed).
    assert.equal(await bridge.syncMembersIfChanged(ring, { storage: creatorSt, fetchImpl: appFetch }), true);
    await bridge.setup(ring, { ping: PING, storage: creatorSt, fetchImpl: appFetch });
    const jo = await bridge.connectFeed(ring, { webhook: JO_FEED, label: "#webring", handle: "@jo", storage: joSt, fetchImpl: appFetch });
    assert.equal(jo.myFeed, "#webring");
    await bridge.connectFeed(ring, { webhook: AL_FEED, handle: "@al", storage: alSt, fetchImpl: appFetch });

    const post = { id: "pst_e2e00001", author: "@jo", text: "Brass Orchard in 3 words", url: "https://x.com/jo/status/9" };
    const r = await bridge.notify(ring, post, { showcase: true, storage: joSt, fetchImpl: appFetch });
    assert.deepEqual(r.sent, ["ping", "webring:2"]);
    assert.ok(sent.some(([u, b]) => u === AL_FEED && b.content.endsWith("https://fixupx.com/jo/status/9")));

    const minor = await bridge.notify(ring, { ...post, id: "pst_e2e00002", text: "my post is up" }, { showcase: false, storage: joSt, fetchImpl: appFetch });
    assert.deepEqual(minor.sent, ["ping"], "non-showcase posts only ping the ring");

    ring.removedMembers = [{ handle: "@jo", removedAt: new Date().toISOString() }];
    assert.equal(await bridge.syncMembersIfChanged(ring, { storage: creatorSt, fetchImpl: appFetch }), true);
    const after = await bridge.notify(ring, { ...post, id: "pst_e2e00003" }, { showcase: true, storage: joSt, fetchImpl: appFetch });
    assert.deepEqual(after.sent, [], "removed member can't announce");
    const st = await bridge.status(ring, { storage: alSt, fetchImpl: appFetch });
    assert.deepEqual([st.feeds, st.myFeed], [1, "#webring"], "Jo's channel was dropped; Al's stays");
  } finally {
    globalThis.fetch = realFetch;
  }
});
