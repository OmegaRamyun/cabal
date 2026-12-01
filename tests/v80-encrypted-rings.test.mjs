// V80a + V80d — encrypted ring content (read support) and popularity tag fallback.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ENC_PREFIX, isEncryptedContent, encryptContent, decryptContent, openEvents } from "../src/ring-crypto.mjs";
import { countFormatUsage } from "../src/popularity.mjs";
import * as nostr from "../src/nostr.mjs";
import { createCampaign } from "../src/campaign.mjs";

const SK = "a".repeat(64);
const SK2 = "b".repeat(64);

test("round trip, prefix, random IV, wrong key and tamper are rejected", async () => {
  const msg = JSON.stringify({ game: { name: "Brass Orchard" }, members: [{ handle: "@jo" }] });
  const c1 = await encryptContent(msg, SK);
  const c2 = await encryptContent(msg, SK);
  assert.ok(c1.startsWith(ENC_PREFIX) && isEncryptedContent(c1));
  assert.notEqual(c1, c2, "fresh IV per message");
  assert.ok(!c1.includes("Brass"), "plaintext never visible");
  assert.equal(await decryptContent(c1, SK), msg);
  assert.equal(await decryptContent(c1, SK.toUpperCase()), msg, "hex case doesn't matter");
  await assert.rejects(decryptContent(c1, SK2));
  const tampered = c1.slice(0, -2) + (c1.endsWith("A") ? "BB" : "AA");
  await assert.rejects(decryptContent(tampered, SK));
  assert.equal(await decryptContent('{"plain":true}', SK), '{"plain":true}', "plaintext passes through");
  assert.equal(isEncryptedContent('{"a":1}'), false);
  assert.equal(isEncryptedContent(null), false);
});

test("deterministic with a fixed IV (wire format pin)", async () => {
  const iv = new Uint8Array(12);
  const a = await encryptContent("hi", SK, { iv });
  assert.equal(a, await encryptContent("hi", SK, { iv }));
  assert.match(a, /^cabal1:[A-Za-z0-9_-]+$/);
});

test("openEvents: decrypts with the key, passes plaintext, drops unreadable", async () => {
  const enc = { id: "e1", kind: 30078, content: await encryptContent('{"x":1}', SK), tags: [] };
  const plain = { id: "e2", kind: 78, content: '{"y":2}', tags: [] };
  const other = { id: "e3", kind: 78, content: await encryptContent('{"z":3}', SK2), tags: [] };
  const out = await openEvents([enc, plain, other], SK);
  assert.deepEqual(out.map((e) => [e.id, e.content]), [["e1", '{"x":1}'], ["e2", '{"y":2}']]);
  assert.deepEqual((await openEvents([enc, plain], null)).map((e) => e.id), ["e2"], "read-only ring: encrypted dropped");
});

test("V80a: popularity counts encrypted campaign events from their public format tags", async () => {
  const content = await encryptContent(JSON.stringify({ formatIds: ["fmt_secret"] }), SK);
  const events = [
    { id: "c1", kind: 30078, pubkey: "p1", tags: [["t", "cabal:format:fmt_a"], ["t", "cabal:format:fmt_b"]], content },
    { id: "c2", kind: 30078, pubkey: "p2", tags: [["t", "cabal:format:fmt_a"]], content: JSON.stringify({ formatIds: ["fmt_a"] }) },
    { id: "c3", kind: 30078, pubkey: "p3", tags: [["t", "cabal:format:fmt_a"]], content: "{broken json" },
    { id: "a1", kind: 78, pubkey: "p1", tags: [["t", "cabal:format:fmt_a"]], content },
  ];
  const u = countFormatUsage(events);
  assert.deepEqual([...u.get("fmt_a").rings].sort(), ["p1", "p2"], "encrypted ring counted, malformed plaintext still ignored");
  assert.equal(u.get("fmt_a").assists, 1);
  assert.equal(u.get("fmt_b").rings.size, 1);
  assert.equal(u.has("fmt_secret"), false, "content stays secret");
});

test("publish with encrypt: content sealed, tags public, sync decrypts back", async () => {
  assert.equal(nostr.WRITE_ENCRYPTED, false, "writes stay plaintext until V80e");
  let ring = createCampaign({
    game: { name: "Brass Orchard", links: { itch: "https://brass.itch.io/orchard" }, tags: ["cozy"] },
    title: "Ring", anchorPost: { platform: "x", url: "https://x.com/b/status/1", text: "Launch!", author: "@b" },
    creator: { name: "B", handle: "@b" }, window: null,
  });
  ring = { ...ring, key: nostr.generateCampaignKey().key };
  const published = [];
  const client = {
    publish: async (ev) => { published.push(ev); return { "wss://r": { ok: true } }; },
    fetch: async () => published,
  };
  await nostr.publishCampaign(client, ring, { encrypt: true });
  assert.ok(published.length >= 2);
  for (const ev of published) {
    assert.ok(isEncryptedContent(ev.content), "every event content encrypted");
    assert.ok(!ev.content.includes("Brass"));
    assert.ok(ev.tags.some((t) => t[0] === "t" && t[1] === "cabal"), "public tags kept");
    assert.ok(await nostr.verifyEvent(ev), "signed over the ciphertext");
  }
  const res = await nostr.syncCampaign(client, [ring], ring.id, nostr.campaignPubkey(ring));
  const synced = res.campaigns.find((c) => c.id === ring.id);
  assert.equal(synced.game.name, "Brass Orchard");
  const blind = await nostr.syncCampaign(client, [], ring.id, nostr.campaignPubkey(ring));
  assert.equal(blind.campaigns.length, 0, "without the key nothing is readable");
});

// ---- V80b: rings follow their own relays ----
test("V80b ringRelays / relaysForCampaigns / adoptRingRelays", () => {
  const ring = { id: "r1", relays: ["wss://a.example/", "wss://b.example"] };
  assert.deepEqual(nostr.ringRelays(ring, ["wss://mine.example"]), ["wss://a.example", "wss://b.example", "wss://mine.example"]);
  assert.deepEqual(nostr.ringRelays({ id: "legacy" }), [...nostr.DEFAULT_RELAYS], "legacy ring uses defaults");
  assert.deepEqual(nostr.ringRelays({ relays: ["http://nope", "ws://evil.example"] }), [...nostr.DEFAULT_RELAYS], "invalid relays ignored");
  assert.deepEqual(nostr.relaysForCampaigns([ring, { id: "x", relays: ["wss://b.example"] }]), ["wss://a.example", "wss://b.example"]);
  assert.deepEqual(nostr.adoptRingRelays({}, ["wss://c.example", "wss://c.example"]), ["wss://c.example"]);
  assert.deepEqual(nostr.adoptRingRelays(ring, ["wss://c.example"]), ["wss://a.example", "wss://b.example"], "keeps its own");
  const many = Array.from({ length: 9 }, (_, i) => `wss://r${i}.example`);
  assert.equal(nostr.adoptRingRelays({}, many).length, nostr.MAX_RING_RELAYS);
});

test("V80b: first publish records relays in the doc; links and syncs carry them", async () => {
  let ring = createCampaign({
    game: { name: "G", links: { itch: "https://g.itch.io/g" }, tags: [] }, title: "R",
    anchorPost: { platform: "x", url: "https://x.com/g/status/1", text: "hi", author: "@g" }, creator: { name: "G", handle: "@g" }, window: null,
  });
  ring = { ...ring, key: nostr.generateCampaignKey().key };
  const published = [];
  const client = { publish: async (ev) => { published.push(ev); return { "wss://r": { ok: true } }; }, fetch: async () => published };
  const res = await nostr.publishCampaign(client, ring, { relays: ["wss://ours.example", "wss://nos.lol"] });
  assert.deepEqual(res.campaign.relays, ["wss://ours.example", "wss://nos.lol"], "stamped ring carries relays");
  assert.deepEqual(JSON.parse(published[0].content).relays, ["wss://ours.example", "wss://nos.lol"], "doc carries relays");
  const frag = nostr.parseCampaignLinkFragment(nostr.campaignLinkFragment(res.campaign, ["wss://ignored.example"]));
  assert.deepEqual(frag.relays, ["wss://ours.example", "wss://nos.lol"], "invite link carries the ring's relays");
  const { key: _k, relays: _r, ...bare } = ring;
  const joined = await nostr.syncCampaign(client, [{ ...bare, key: ring.key }], ring.id, nostr.campaignPubkey(ring));
  assert.deepEqual(joined.campaigns.find((c) => c.id === ring.id).relays, ["wss://ours.example", "wss://nos.lol"], "members adopt the ring's relays on sync");
});
