// V81 (coordinator) — member-key signing: the integration gap Track C's
// merge exposed. publishCampaign signs posts/assists with the MEMBER key
// whenever the ring carries a membership doc, the campaign doc stays
// campaign-key signed, and publishing a V81 ring without a member keypair
// throws instead of silently losing the post. Legacy rings (no
// memberPubkeys) still sign everything with the campaign key.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as N from "../src/nostr.mjs";
import * as M from "../src/membership.mjs";
import * as E from "../src/envelope.mjs";

const T = "2026-11-23T10:00:00.000Z";
const campKP = N.generateCampaignKey();

const mem = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};

const mkCampaign = (overrides = {}) => ({
  id: "cmp_ring00001",
  game: "ToonSouls",
  title: "Ring",
  createdBy: "@a",
  members: [{ name: "A", handle: "@a" }, { name: "B", handle: "@b" }],
  removedMembers: [],
  window: null,
  createdAt: T,
  key: campKP.key,
  posts: [{ id: "pst_aaaa0001", author: "@a", platform: "x", url: "https://x.com/a/status/1", text: "hi", createdAt: T, assists: [] }],
  anchorPost: { author: "@a", platform: "x", url: "https://x.com/a/status/1" },
  ...overrides,
});

const fakeClient = () => {
  const published = [];
  return {
    published,
    publish: async (e) => { published.push(e); return { "wss://a.example": { ok: true } }; },
    fetch: async () => [...published],
  };
};

// ---- ensureMemberInDoc -----------------------------------------------------
test("ensureMemberInDoc: first call adds the pubkey (added=true), second is a no-op (added=false, same keypair)", () => {
  const st = mem();
  const c0 = mkCampaign();
  const first = M.ensureMemberInDoc(c0, st);
  assert.equal(first.added, true);
  assert.deepEqual(M.memberPubkeys(first.campaign), [first.memberKeypair.pubkey]);
  assert.equal(first.campaign.posts.length, 1, "clone keeps the posts");
  const second = M.ensureMemberInDoc(first.campaign, st);
  assert.equal(second.added, false);
  assert.equal(second.memberKeypair.secret, first.memberKeypair.secret, "same browser, same member key");
  assert.deepEqual(M.memberPubkeys(second.campaign), [first.memberKeypair.pubkey]);
});

// ---- member-key signing ----------------------------------------------------
test("publishCampaign on a V81 ring: campaign doc campaign-key signed, post member-signed, both encrypted", async () => {
  const st = mem();
  const ensured = M.ensureMemberInDoc(mkCampaign(), st);
  const client = fakeClient();
  await N.publishCampaign(client, ensured.campaign, { memberKeypair: ensured.memberKeypair, backup: "never" });
  assert.equal(client.published.length, 2, "campaign event + one post");
  const [doc, post] = client.published;
  assert.equal(doc.kind, N.KIND_CAMPAIGN, "doc is the dedicated kind");
  assert.equal(doc.pubkey, campKP.pubkey, "campaign doc stays campaign-key signed");
  assert.equal(post.kind, N.KIND_APP_RECORD);
  assert.equal(post.pubkey, ensured.memberKeypair.pubkey, "post is member-signed, not campaign-key signed");
  assert.notEqual(post.pubkey, campKP.pubkey);
  assert.ok(E.isEncrypted(doc.content) && E.isEncrypted(post.content), "both payloads are ciphertext on the relay");
  const docPlain = JSON.parse(await E.decryptPayload(doc.content, campKP.key));
  assert.deepEqual(docPlain.memberPubkeys, [ensured.memberKeypair.pubkey], "the doc carries the membership list");
});

test("publishCampaign on a V81 ring without a member keypair throws (fail loud, never silent loss)", async () => {
  const st = mem();
  const ensured = M.ensureMemberInDoc(mkCampaign(), st);
  const client = fakeClient();
  await assert.rejects(
    () => N.publishCampaign(client, ensured.campaign, { backup: "never" }),
    /Member key required/,
  );
  assert.equal(client.published.length, 0, "nothing was published");
});

test("publishCampaign on a legacy ring (no memberPubkeys) still signs posts with the campaign key, even when a member keypair is passed", async () => {
  const st = mem();
  const memberKP = M.ensureMemberKeypair(st, "cmp_ring00001");
  const client = fakeClient();
  await N.publishCampaign(client, mkCampaign(), { memberKeypair: memberKP, backup: "never" });
  assert.equal(client.published.length, 2);
  const [, post] = client.published;
  assert.equal(post.pubkey, campKP.pubkey, "legacy merge only accepts campaign-key-signed posts");
});

test("publishCampaign with campaignEventOnly publishes just the campaign doc (join-time membership republish)", async () => {
  const st = mem();
  const ensured = M.ensureMemberInDoc(mkCampaign(), st);
  const client = fakeClient();
  const res = await N.publishCampaign(client, ensured.campaign, { campaignEventOnly: true, memberKeypair: ensured.memberKeypair, backup: "never" });
  assert.equal(client.published.length, 1);
  assert.equal(client.published[0].kind, N.KIND_CAMPAIGN);
  assert.ok(res.campaign, "the republish stamps the campaign as published");
});

// ---- invite join: link key must decrypt (live-verification bug, 2026-11-26) ----
test("syncCampaign decrypts with the link key (opts.auth) when the campaign is not local — invite join", async () => {
  const st = mem();
  const ensured = M.ensureMemberInDoc(mkCampaign(), st);
  const pub = fakeClient();
  await N.publishCampaign(pub, ensured.campaign, { memberKeypair: ensured.memberKeypair, backup: "never" });
  const fetchClient = fakeClient();
  fetchClient.published.push(...pub.published);
  // Bob: empty local state, link key as opts.auth, campaign pubkey known from the link.
  const res = await N.syncCampaign(fetchClient, [], "cmp_ring00001", N.campaignPubkey(ensured.campaign), { auth: campKP.key });
  assert.equal(res.decryptFailed, 0, "link key decrypts both events");
  const found = res.campaigns.find((c) => c.id === "cmp_ring00001");
  assert.ok(found, "the ring is found on join");
  assert.equal(found.posts.length, 1, "the post merges on join");
  assert.deepEqual(M.memberPubkeys(found), [ensured.memberKeypair.pubkey]);
});

test("syncCampaign without any key leaves encrypted events undecodable (read-only ring cannot read ciphertext)", async () => {
  const st = mem();
  const ensured = M.ensureMemberInDoc(mkCampaign(), st);
  const pub = fakeClient();
  await N.publishCampaign(pub, ensured.campaign, { memberKeypair: ensured.memberKeypair, backup: "never" });
  const fetchClient = fakeClient();
  fetchClient.published.push(...pub.published);
  const res = await N.syncCampaign(fetchClient, [], "cmp_ring00001", N.campaignPubkey(ensured.campaign));
  assert.equal(res.campaigns.length, 0, "no campaign merges without the key");
});

// ---- round-trip: member-signed post survives fetch + merge ------------------
test("round-trip: a member-signed post published on a V81 ring is accepted by syncCampaign's merge", async () => {
  const st = mem();
  const ensured = M.ensureMemberInDoc(mkCampaign(), st);
  const pub = fakeClient();
  await N.publishCampaign(pub, ensured.campaign, { memberKeypair: ensured.memberKeypair, backup: "never" });
  // A second browser: same campaign key + membership doc in local state,
  // no posts yet. It fetches the published events and merges.
  const fetchClient = fakeClient();
  fetchClient.published.push(...pub.published);
  const local = [mkCampaign({ memberPubkeys: [ensured.memberKeypair.pubkey], posts: [] })];
  const res = await N.syncCampaign(fetchClient, local, "cmp_ring00001");
  assert.equal(res.decryptFailed, 0, "everything decrypted");
  const merged = res.campaigns.find((c) => c.id === "cmp_ring00001");
  assert.equal(merged.posts.length, 1, "the member-signed post is in the merged ring");
  assert.equal(merged.posts[0].id, "pst_aaaa0001");
  assert.deepEqual(M.memberPubkeys(merged), [ensured.memberKeypair.pubkey]);
});
