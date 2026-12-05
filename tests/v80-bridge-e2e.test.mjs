// App <-> Worker, end to end in one process: connect, announce, remove.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as bridge from "../src/bridge.mjs";
import worker from "../api/src/index.js";
import { generateCampaignKey } from "../src/nostr.mjs";
import { ensureMemberKeypair } from "../src/membership.mjs";

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const kv = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } }; };
const HOOK = "https://discord.com/api/webhooks/42/tokenABC";

test("creator connects Discord; a member's post is announced; a removed member's isn't", async () => {
  const env = { BRIDGE: kv() };
  const discord = [];
  const realFetch = globalThis.fetch;
  // Route the app's calls into the Worker; the Worker's own calls (Discord) are recorded.
  const workerFetch = async (url, init) => {
    if (String(url).startsWith("https://discord.com/")) { discord.push(JSON.parse(init.body)); return new Response("{}"); }
    throw new Error(`unexpected ${url}`);
  };
  globalThis.fetch = workerFetch;
  const appFetch = (url, init) => worker.fetch(new Request(url, init), env, { waitUntil() {} });
  try {
    const { key } = generateCampaignKey();
    const creatorSt = mem(), memberSt = mem();
    const ring = { id: "cmp_e2e00001", title: "Launch ring", key, game: { name: "Brass Orchard" }, members: [{ handle: "@me" }, { handle: "@jo" }], posts: [] };
    const jo = ensureMemberKeypair(memberSt, ring.id);
    ring.memberPubkeys = [ensureMemberKeypair(creatorSt, ring.id).pubkey, jo.pubkey];

    const st = await bridge.setup(ring, { discord: HOOK, storage: creatorSt, fetchImpl: appFetch });
    assert.deepEqual([st.connected, st.discord, st.members], [true, true, 2]);

    const post = { id: "pst_e2e00001", author: "@jo", text: "Trailer is up", url: "https://bsky.app/profile/jo/post/9" };
    const r = await bridge.notify(ring, post, { storage: memberSt, fetchImpl: appFetch });
    assert.deepEqual(r.sent, ["discord"]);
    assert.equal(discord[0].embeds[0].title, "@jo posted about Brass Orchard");

    ring.removedMembers = [{ handle: "@jo", removedAt: new Date().toISOString() }];
    assert.equal(await bridge.syncMembersIfChanged(ring, { storage: creatorSt, fetchImpl: appFetch }), true);
    const r2 = await bridge.notify(ring, { ...post, id: "pst_e2e00002" }, { storage: memberSt, fetchImpl: appFetch });
    assert.deepEqual(r2.sent, [], "removed member can't announce");
    assert.equal(discord.length, 1);

    const outsider = await bridge.setup(ring, { discord: null, storage: memberSt, fetchImpl: appFetch }).catch((e) => e.message);
    assert.match(String(outsider), /Only the ring's creator/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
