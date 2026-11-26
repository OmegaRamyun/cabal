// V81 acceptance: dedicated campaign kind 30378 + per-member keys +
// membership doc. (Brief: cabal-bench/v81-track-a-kind-membership.md.)
// Legacy kind 30078 campaign events and kind 1 post/assist events are
// constructed ONLY as back-compat decode fixtures below — src/nostr.mjs
// never constructs one (grep-proof in tasks/v81-kind-membership.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as N from "../src/nostr.mjs";
import * as M from "../src/membership.mjs";

const T = "2026-11-24T10:00:00.000Z";
const campKP = N.generateCampaignKey();
const memberA = N.generateCampaignKey(); // per-member keypair (secret never published)
const memberB = N.generateCampaignKey();
const rogue = N.generateCampaignKey();

const mkCampaign = (overrides = {}) => ({
  id: "cmp_v81test01",
  game: "Test Game",
  title: "V81 Ring",
  createdBy: "@a",
  members: [{ name: "A", handle: "@a" }, { name: "B", handle: "@b" }],
  removedMembers: [],
  window: null,
  createdAt: T,
  key: campKP.key,
  posts: [{
    id: "pst_v81test01", author: "@a", platform: "x",
    url: "https://x.com/a/status/1", text: "hello", createdAt: T, assists: [],
  }],
  anchorPost: { author: "@a", platform: "x", url: "https://x.com/a/status/1" },
  ...overrides,
});
const mkPost = (overrides = {}) => ({
  id: "pst_v81test01", author: "@a", platform: "x",
  url: "https://x.com/a/status/1", text: "hello", createdAt: T, ...overrides,
});
const fakeStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};

test("kinds: KIND_CAMPAIGN is 30378, KIND_CAMPAIGN_LEGACY is 30078 (decode-only)", () => {
  assert.equal(N.KIND_CAMPAIGN, 30378);
  assert.equal(N.KIND_CAMPAIGN_LEGACY, 30078);
  assert.equal(N.KIND_APP_RECORD, 78);
});

test("campaignEvent publishes kind 30378 and carries memberPubkeys (stripLocal keeps it)", async () => {
  const c = mkCampaign({ memberPubkeys: [memberA.pubkey, memberB.pubkey] });
  const ev = await N.signEvent(N.campaignEvent(c, { createdAt: 1000 }), c.key);
  assert.equal(ev.kind, 30378);
  assert.equal(ev.pubkey, campKP.pubkey);
  const body = JSON.parse(ev.content);
  assert.deepEqual(body.memberPubkeys, [memberA.pubkey, memberB.pubkey]);
  assert.equal(body.key, undefined, "campaign key must never appear in campaign event");
  assert.equal(await N.verifyEvent(ev), true);
  assert.equal(N.decodeEvent(ev).type, "campaign");

  // Removal + adoption republish the same new kind.
  assert.equal(N.removalEvent(c).kind, 30378);
  assert.equal(N.adoptionEvent(c).kind, 30378);
  // naddr + campaign address use the new kind.
  assert.equal(N.campaignAddress(campKP.pubkey, c.id), `30378:${campKP.pubkey}:cabal:cmp_v81test01`);
  assert.equal(N.naddrDecode(N.naddrEncode({ identifier: `cabal:${c.id}`, pubkey: campKP.pubkey })).kind, 30378);
});

test("post/assist a-tags use the new-kind address", () => {
  const c = mkCampaign();
  const pe = N.postEvent(c, mkPost(), { createdAt: 1001 });
  assert.equal(pe.kind, 78);
  assert.deepEqual(pe.tags.find((t) => t[0] === "a"), ["a", `30378:${campKP.pubkey}:cabal:cmp_v81test01`]);
  const ee = N.encryptionEvent(c, mkPost(), { handle: "@b", contributedAt: T }, { createdAt: 1002 });
  assert.deepEqual(ee.tags.find((t) => t[0] === "a"), ["a", `30378:${campKP.pubkey}:cabal:cmp_v81test01`]);
});

test("decodeEvent accepts a legacy kind 30078 campaign event", async () => {
  const c = mkCampaign({ memberPubkeys: [memberA.pubkey] });
  const legacy = await N.signEvent({
    kind: 30078, created_at: 1000,
    tags: [["d", `cabal:${c.id}`], ["t", "cabal"]],
    content: N.campaignEvent(c, { createdAt: 1000 }).content,
  }, c.key);
  const d = N.decodeEvent(legacy);
  assert.equal(d.type, "campaign");
  assert.equal(d.campaignId, "cmp_v81test01");
  // ...and the merged ring adopts its membership doc.
  const merged = N.applyRelayEvents([], [legacy]).campaigns[0];
  assert.deepEqual(merged.memberPubkeys, [memberA.pubkey]);
});

test("decodeEvent accepts legacy kind 1 post/assist with either a-tag kind", async () => {
  const c = mkCampaign();
  for (const kindPrefix of ["30378", "30078"]) {
    const legacyPost = await N.signEvent({
      kind: 1, created_at: 1001,
      tags: [["a", `${kindPrefix}:${campKP.pubkey}:cabal:cmp_v81test01`], ["t", "cabal"], ["cabal-post", "pst_v81test01"]],
      content: JSON.stringify(mkPost()),
    }, c.key);
    assert.equal(N.decodeEvent(legacyPost).type, "post");
  }
});

test("filtersForCampaign queries both campaign kinds", () => {
  assert.deepEqual(N.filtersForCampaign("cmp_v81test01", campKP.pubkey), [
    { kinds: [30378, 30078], "#d": ["cabal:cmp_v81test01"], authors: [campKP.pubkey] },
    // V81 (Track C decision, merged): the posts filter carries NO `authors` —
    // member-signed posts are authored by member keys; the `#a` tag scopes it.
    { kinds: [78], "#a": [`30378:${campKP.pubkey}:cabal:cmp_v81test01`] },
  ]);
  assert.deepEqual(N.filtersForCampaign("cmp_v81test01"), [
    { kinds: [30378, 30078], "#d": ["cabal:cmp_v81test01"] },
  ]);
});

test("membership helpers round-trip: generate -> persist -> load -> same pubkey", () => {
  const st = fakeStorage();
  assert.equal(M.loadMemberKeypair(st, "cmp_v81test01"), null);
  const first = M.ensureMemberKeypair(st, "cmp_v81test01");
  assert.match(first.secret, /^[0-9a-f]{64}$/);
  assert.match(first.pubkey, /^[0-9a-f]{64}$/);
  const again = M.ensureMemberKeypair(st, "cmp_v81test01");
  assert.deepEqual(again, first, "second call returns the stored keypair, not a fresh one");
  assert.deepEqual(M.loadMemberKeypair(st, "cmp_v81test01"), first);
  // A second campaign gets its own, different keypair.
  const other = M.ensureMemberKeypair(st, "cmp_other0002");
  assert.notEqual(other.pubkey, first.pubkey);
  assert.deepEqual(M.loadMemberKeypair(st, "cmp_v81test01"), first);
  // Corrupt stored value regenerates instead of throwing.
  st.setItem(M.MEMBER_KEYS_STORAGE_KEY, JSON.stringify({ cmp_v81test01: "not-a-key" }));
  const regen = M.ensureMemberKeypair(st, "cmp_v81test01");
  assert.notEqual(regen.secret, "not-a-key");
  assert.equal(M.loadMemberKeypair(st, "cmp_v81test01").pubkey, regen.pubkey);
});

test("memberPubkeys validates, dedupes, caps at 50; with/remove/isMember are pure", () => {
  const bad = "zz".repeat(32);
  const list = [memberA.pubkey, memberA.pubkey, bad, "ABCDEF".repeat(10) + "ab", memberB.pubkey, 42, null];
  assert.deepEqual(M.memberPubkeys({ memberPubkeys: list }), [memberA.pubkey, memberB.pubkey]);
  assert.deepEqual(M.memberPubkeys({}), []);
  assert.deepEqual(M.memberPubkeys(null), []);
  assert.deepEqual(M.memberPubkeys({ memberPubkeys: "nope" }), []);
  const over = Array.from({ length: 60 }, (_, i) => N.generateCampaignKey().pubkey);
  assert.equal(M.memberPubkeys({ memberPubkeys: over }).length, 50);

  const c = mkCampaign();
  const added = M.withMemberPubkey(c, memberA.pubkey);
  assert.deepEqual(added.memberPubkeys, [memberA.pubkey]);
  assert.equal(c.memberPubkeys, undefined, "withMemberPubkey must not mutate");
  assert.deepEqual(M.withMemberPubkey(added, memberA.pubkey).memberPubkeys, [memberA.pubkey], "duplicate add is a no-op");
  assert.deepEqual(M.withMemberPubkey(added, bad).memberPubkeys, [memberA.pubkey], "invalid pubkey is ignored");
  const added2 = M.withMemberPubkey(added, memberB.pubkey);
  assert.deepEqual(added2.memberPubkeys, [memberA.pubkey, memberB.pubkey]);
  assert.equal(M.isMemberPubkey(added2, memberA.pubkey), true);
  assert.equal(M.isMemberPubkey(added2, rogue.pubkey), false);
  assert.equal(M.isMemberPubkey(added2, bad), false);
  const removed = M.removeMemberPubkey(added2, memberA.pubkey);
  assert.deepEqual(removed.memberPubkeys, [memberB.pubkey]);
  assert.deepEqual(added2.memberPubkeys, [memberA.pubkey, memberB.pubkey], "removeMemberPubkey must not mutate");
  assert.equal(M.isMemberPubkey(removed, memberA.pubkey), false);
});

test("applyRelayEvents adopts memberPubkeys from a newer campaign event (validated, deduped, capped)", async () => {
  const c = mkCampaign({ memberPubkeys: [memberA.pubkey, memberA.pubkey, "zz".repeat(32)] });
  const ce = await N.signEvent(N.campaignEvent(c, { createdAt: 1000 }), c.key);
  const merged = N.applyRelayEvents([], [ce]).campaigns[0];
  assert.deepEqual(merged.memberPubkeys, [memberA.pubkey]);

  // A newer doc without memberPubkeys leaves the local list untouched.
  const c2 = mkCampaign();
  delete c2.memberPubkeys;
  const ce2 = await N.signEvent(N.campaignEvent(c2, { createdAt: 2000 }), c.key);
  const kept = N.applyRelayEvents([merged], [ce2]).campaigns[0];
  assert.deepEqual(kept.memberPubkeys, [memberA.pubkey]);

  // A newer doc WITH a list replaces it (revocation path).
  const c3 = mkCampaign({ memberPubkeys: [memberB.pubkey] });
  const ce3 = await N.signEvent(N.campaignEvent(c3, { createdAt: 3000 }), c.key);
  const replaced = N.applyRelayEvents([merged], [ce3]).campaigns[0];
  assert.deepEqual(replaced.memberPubkeys, [memberB.pubkey]);
});

test("applyRelayEvents authority: member accepted, non-member rejected, legacy ring falls back to campaign key", async () => {
  const c = mkCampaign({ memberPubkeys: [memberA.pubkey, memberB.pubkey] });
  const ce = await N.signEvent(N.campaignEvent(c, { createdAt: 1000 }), c.key);
  const base = N.applyRelayEvents([], [ce]).campaigns;

  // Listed member A posts, signed with A's own key.
  const memberPost = await N.signEvent(N.postEvent(c, mkPost({ id: "pst_v81member1" }), { createdAt: 1001 }), memberA.key);
  assert.equal(memberPost.pubkey, memberA.pubkey);
  const rMember = N.applyRelayEvents(base, [memberPost]);
  assert.equal(rMember.applied, 1);
  assert.equal(rMember.campaigns[0].posts.length, 2); // fixture post + member post
  assert.deepEqual(rMember.rejected, []);

  // Stranger key posts: rejected, never merged.
  const roguePost = await N.signEvent(N.postEvent(c, mkPost({ id: "pst_rogue0001" }), { createdAt: 1002 }), rogue.key);
  const rRogue = N.applyRelayEvents(base, [roguePost]);
  assert.equal(rRogue.applied, 0);
  assert.equal(rRogue.rejected[0].reason, "wrong-author");
  assert.equal(rRogue.campaigns[0].posts.length, 1);

  // Even the campaign key itself is NOT a member write once the doc exists.
  const campKeyPost = await N.signEvent(N.postEvent(c, mkPost({ id: "pst_campkey001" }), { createdAt: 1003 }), c.key);
  const rCampKey = N.applyRelayEvents(base, [campKeyPost]);
  assert.equal(rCampKey.applied, 0);
  assert.equal(rCampKey.rejected[0].reason, "wrong-author");

  // Legacy ring (no memberPubkeys): campaign-key-signed post accepted exactly as before.
  const legacy = mkCampaign();
  const lce = await N.signEvent(N.campaignEvent(legacy, { createdAt: 1000 }), legacy.key);
  const lbase = N.applyRelayEvents([], [lce]).campaigns;
  assert.equal(lbase[0].memberPubkeys, undefined);
  const legacyPost = await N.signEvent(N.postEvent(legacy, mkPost({ id: "pst_legacy0001" }), { createdAt: 1001 }), legacy.key);
  const rLegacy = N.applyRelayEvents(lbase, [legacyPost]);
  assert.equal(rLegacy.applied, 1);
  assert.equal(rLegacy.campaigns[0].posts.length, 2);
  // ...but a stranger key is still rejected on a legacy ring.
  const rLegacyRogue = N.applyRelayEvents(lbase, [roguePost]);
  assert.equal(rLegacyRogue.applied, 0);
  assert.equal(rLegacyRogue.rejected[0].reason, "wrong-author");
});
