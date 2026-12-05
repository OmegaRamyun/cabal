// Leaving and deleting rings (Dec 5).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as X from "../src/ring-exit.mjs";
import * as N from "../src/nostr.mjs";

const mem = (init = {}) => { const m = new Map(Object.entries(init)); return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const ring = () => ({
  id: "cmp_exit0001", title: "Farming ring", key: N.generateCampaignKey().key, createdBy: "@me",
  game: { name: "Brass Orchard", links: { steam: "https://store.steampowered.com/app/1/" }, tags: ["cozy"] },
  members: [{ handle: "@me" }, { handle: "@jo" }],
  memberPubkeys: ["a".repeat(64), "b".repeat(64)],
  posts: [{ id: "pst_1", author: "@jo", url: "https://x.com/jo/status/1", createdAt: "2026-12-01T00:00:00Z", assists: [], nostr: { eventId: "c".repeat(64) } }],
  plan: [{ id: "pln_abcdef", at: "2026-12-09T10:00:00Z", platform: "x", note: "" }],
});

test("leaving: off the member list, recorded as removed by yourself, your key dropped", () => {
  const next = X.leaveRingDoc(ring(), "@jo", "b".repeat(64), "2026-12-05T10:00:00.000Z");
  assert.deepEqual(next.members.map((m) => m.handle), ["@me"]);
  assert.deepEqual(next.removedMembers, [{ handle: "@jo", removedAt: "2026-12-05T10:00:00.000Z", removedBy: "@jo" }]);
  assert.deepEqual(next.memberPubkeys, ["a".repeat(64)]);
  assert.equal(next.posts.length, 1, "your posts stay in the ring's history");
});

test("the deleted marker carries nothing but what members need to remove the ring", () => {
  const t = X.tombstone(ring(), "@me", "2026-12-05T10:00:00.000Z");
  assert.equal(t.deleted, true);
  assert.equal(t.title, "Farming ring");
  assert.deepEqual([t.members, t.posts, t.plan, t.game.name, t.game.links], [[], [], [], "", {}]);
});

test("a synced deleted marker marks the ring deleted, and only newer than what we have", async () => {
  const r = ring();
  const ev = await N.signEvent(N.campaignEvent(X.tombstone(r, "@me"), { createdAt: 2000 }), r.key);
  const local = [{ ...r, nostr: { pubkey: N.campaignPubkey(r), eventId: "x".repeat(64), createdAt: 1000 } }];
  const merged = N.applyRelayEvents(local, [ev]);
  const c = merged.campaigns.find((x) => x.id === r.id);
  assert.equal(c.deleted, true);
  assert.deepEqual(X.deletedRings(merged.campaigns).map((x) => x.id), [r.id]);
});

test("deletion requests are NIP-09 kind 5 with the ring address and event ids", () => {
  const r = ring();
  const ev = N.deletionEvent({ address: N.campaignAddress(N.campaignPubkey(r), r.id), eventIds: ["c".repeat(64), "not-an-id"], createdAt: 5 });
  assert.equal(ev.kind, 5);
  assert.deepEqual(ev.tags, [["a", `30378:${N.campaignPubkey(r)}:cabal:${r.id}`], ["k", "30378"], ["e", "c".repeat(64)]]);
});

test("forgetting a ring clears this browser's keys, relays, reminders and seen notices for it only", () => {
  const st = mem({
    "cabal.v2.memberKeys": JSON.stringify({ cmp_exit0001: "k1", cmp_other: "k2" }),
    "cabal.v2.rendezvous": JSON.stringify({ cmp_exit0001: ["wss://r"], cmp_other: ["wss://s"] }),
    "cabal.v2.bridgeSync": JSON.stringify({ cmp_exit0001: "x" }),
    "cabal.v2.planDone": JSON.stringify(["cmp_exit0001:pln_1", "cmp_other:pln_2"]),
    "cabal.v2.planFired": JSON.stringify(["cmp_exit0001:pln_1"]),
    "cabal.v2.notifySeen": JSON.stringify({ primed: ["cmp_exit0001", "cmp_other"], seen: ["cmp_exit0001:p:1", "cmp_other:p:2"] }),
  });
  X.purgeLocal(st, "cmp_exit0001");
  const j = (k) => JSON.parse(st.getItem(k));
  assert.deepEqual(j("cabal.v2.memberKeys"), { cmp_other: "k2" });
  assert.deepEqual(j("cabal.v2.rendezvous"), { cmp_other: ["wss://s"] });
  assert.deepEqual(j("cabal.v2.bridgeSync"), {});
  assert.deepEqual(j("cabal.v2.planDone"), ["cmp_other:pln_2"]);
  assert.deepEqual(j("cabal.v2.planFired"), []);
  assert.deepEqual(j("cabal.v2.notifySeen"), { primed: ["cmp_other"], seen: ["cmp_other:p:2"] });
});

test("my own post event ids only", () => {
  assert.deepEqual(X.myPostEventIds(ring(), "@JO"), ["c".repeat(64)]);
  assert.deepEqual(X.myPostEventIds(ring(), "@me"), []);
});

test("delete asks 'Are you sure?' and gives 10 s to undo; leave gives 6 s", () => {
  assert.equal(X.DELETE_UNDO_MS, 10000);
  assert.equal(X.LEAVE_UNDO_MS, 6000);
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const del = app.slice(app.indexOf("async function deleteRing"), app.indexOf("async function commitDelete"));
  assert.ok(del.indexOf("confirmDialog") >= 0 && del.indexOf("confirmDialog") < del.indexOf("DELETE_UNDO_MS"), "confirm first, then the undo toast");
});
