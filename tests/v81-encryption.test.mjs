import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../src/envelope.mjs";
import * as N from "../src/nostr.mjs";

const T = "2026-11-23T10:00:00.000Z";
const campKP = N.generateCampaignKey();
const rogueKP = N.generateCampaignKey();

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

// ---- envelope primitives ---------------------------------------------------
test("envelope: encrypt/decrypt round-trip; fresh IV per call; prefix constant", async () => {
  assert.equal(E.ENCRYPTED_PREFIX, "cabal-enc:v1:");
  const plain = JSON.stringify({ id: "cmp_ring00001", title: "Ring" });
  const enc = await E.encryptPayload(plain, campKP.key);
  assert.ok(E.isEncrypted(enc));
  assert.equal(await E.decryptPayload(enc, campKP.key), plain);
  // Same plaintext twice -> different ciphertext (random 12-byte IV).
  const enc2 = await E.encryptPayload(plain, campKP.key);
  assert.notEqual(enc, enc2);
  assert.equal(await E.decryptPayload(enc2, campKP.key), plain);
  // deriveKey is deterministic: a key derived twice decrypts what the
  // first derivation encrypted (keys are non-extractable by design).
  const k1 = await E.deriveKey(campKP.key);
  const k2 = await E.deriveKey(campKP.key);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv }, k1, new TextEncoder().encode("x"));
  assert.equal(new TextDecoder().decode(await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv }, k2, ct)), "x");
  await assert.rejects(() => E.deriveKey("not-a-key"), TypeError);
  await assert.rejects(() => E.deriveKey("00".repeat(31)), TypeError);
});

test("envelope: wrong key, tampered ciphertext, malformed envelope all return null", async () => {
  const enc = await E.encryptPayload("hello ring", campKP.key);
  assert.equal(await E.decryptPayload(enc, rogueKP.key), null, "wrong key must fail");
  // Tamper with the last base64 char (inside the GCM tag / ciphertext).
  const tampered = enc.slice(0, -1) + (enc.endsWith("A") ? "B" : "A");
  assert.equal(await E.decryptPayload(tampered, campKP.key), null, "tampered ciphertext must fail");
  // Truncated envelope (IV + tag minimum is 28 bytes).
  assert.equal(await E.decryptPayload(E.ENCRYPTED_PREFIX + "AAAA", campKP.key), null);
  assert.equal(await E.decryptPayload(E.ENCRYPTED_PREFIX + "!!!not-base64!!!", campKP.key), null);
  assert.equal(await E.decryptPayload("not an envelope", campKP.key), null);
  assert.equal(await E.decryptPayload(null, campKP.key), null);
  assert.equal(E.isEncrypted("not an envelope"), false);
  assert.equal(E.isEncrypted(null), false);
});

test("envelope: maybeDecrypt passes legacy plaintext through, null only on failed decrypt", async () => {
  const legacy = JSON.stringify({ id: "cmp_ring00001" });
  assert.equal(await E.maybeDecrypt(legacy, campKP.key), legacy);
  assert.equal(await E.maybeDecrypt(legacy, rogueKP.key), legacy, "legacy needs no key");
  const enc = await E.encryptPayload("secret", campKP.key);
  assert.equal(await E.maybeDecrypt(enc, campKP.key), "secret");
  assert.equal(await E.maybeDecrypt(enc, rogueKP.key), null);
});

// ---- publish path encrypts -------------------------------------------------
test("publishCampaign emits prefixed ciphertext; tags stay plaintext; signature covers ciphertext", async () => {
  const published = [];
  const client = { publish: async (e) => { published.push(e); return { "wss://a.example": { ok: true } }; } };
  const c = mkCampaign();
  c.posts[0].assists = [{ handle: "@b", status: "contributed", contributedAt: T, note: "Shared it." }];
  const res = await N.publishCampaign(client, c);
  assert.equal(published.length, 3, "campaign + post + assist");
  for (const e of published) {
    assert.ok(E.isEncrypted(e.content), `kind ${e.kind} content must be encrypted`);
    assert.equal(await N.verifyEvent(e), true, "signature must verify over the ciphertext");
    // Tags are plaintext and unchanged (relays filter on them).
    assert.ok(e.tags.some((t) => t[0] === "t" && t[1] === "cabal"));
    assert.equal(JSON.stringify(published).includes(c.key), false, "campaign key must never leak");
  }
  const [ce, pe, ae] = published;
  assert.deepEqual(ce.tags[0], ["d", "cabal:cmp_ring00001"]);
  assert.equal(JSON.parse(await E.decryptPayload(ce.content, c.key)).title, "Ring");
  assert.equal(JSON.parse(await E.decryptPayload(pe.content, c.key)).id, "pst_aaaa0001");
  assert.deepEqual(pe.tags.find((t) => t[0] === "cabal-post"), ["cabal-post", "pst_aaaa0001"]);
  assert.equal(JSON.parse(await E.decryptPayload(ae.content, c.key)).note, "Shared it.");
  // Stamp still works on the encrypted campaign event.
  assert.equal(res.campaign.nostr.eventId, ce.id);
  assert.equal(res.campaign.nostr.createdAt, ce.created_at);
});

test("publishRemoval / publishAdoption emit prefixed ciphertext", async () => {
  const published = [];
  const client = { publish: async (e) => { published.push(e); return { "wss://a.example": { ok: true } }; } };
  const c = mkCampaign();
  const rem = await N.publishRemoval(client, c, { by: "@a" });
  assert.ok(E.isEncrypted(rem.event.content));
  assert.equal(await N.verifyEvent(rem.event), true);
  assert.equal(JSON.parse(await E.decryptPayload(rem.event.content, c.key)).id, "cmp_ring00001");
  const ad = await N.publishAdoption(client, { ...c, formatIds: ["fmt_algoigno"] });
  assert.ok(E.isEncrypted(ad.event.content));
  assert.deepEqual(ad.event.tags.find((t) => t[0] === "t" && String(t[1]).startsWith("cabal:format:")), ["t", "cabal:format:fmt_algoigno"]);
});

// ---- sync path decrypts before merge ---------------------------------------
async function signedEncrypted(template, key) {
  return N.signEvent({ ...template, content: await E.encryptPayload(template.content, key) }, key);
}

test("syncCampaign decrypts before merge; undecryptable events dropped and counted", async () => {
  const local = mkCampaign();
  const ce = await signedEncrypted(N.campaignEvent(local, { createdAt: 1000 }), local.key);
  const p2 = { id: "pst_bbbb0002", author: "@b", platform: "reddit", url: "https://reddit.com/r/x/1", createdAt: "2026-11-24T10:00:00.000Z" };
  const pe = await signedEncrypted(N.postEvent(local, p2, { createdAt: 1100 }), local.key);
  // A peer post encrypted under a DIFFERENT key: undecryptable here.
  const bad = await signedEncrypted(N.postEvent(local, { id: "pst_cccc0003", author: "@x", platform: "x", url: "https://x.com/x/status/9", createdAt: T }, { createdAt: 1200 }), rogueKP.key);
  // A legacy PLAINTEXT post event (pre-V81 ring) passes through unchanged.
  const legacy = await N.signEvent(N.postEvent(local, { id: "pst_dddd0004", author: "@a", platform: "x", url: "https://x.com/a/status/2", createdAt: T }, { createdAt: 1300 }), local.key);

  const client = { fetch: async () => [ce, pe, bad, legacy] };
  const r = await N.syncCampaign(client, [local], "cmp_ring00001");
  assert.equal(r.decryptFailed, 1, "one undecryptable event counted");
  assert.equal(r.campaigns[0].posts.length, 3, "campaign post + decrypted peer post + legacy post");
  assert.ok(r.campaigns[0].posts.some((p) => p.id === "pst_bbbb0002"), "decrypted post lands in the merged campaign");
  assert.ok(r.campaigns[0].posts.some((p) => p.id === "pst_dddd0004"), "legacy plaintext still merges");
  assert.ok(!r.campaigns[0].posts.some((p) => p.id === "pst_cccc0003"), "undecryptable post is dropped");
  assert.equal(r.applied, 3);
});

test("syncCampaign: all-plaintext legacy fetch reports decryptFailed 0", async () => {
  const local = mkCampaign();
  const ce = await N.signEvent(N.campaignEvent(local, { createdAt: 1000 }), local.key);
  const client = { fetch: async () => [ce] };
  const r = await N.syncCampaign(client, [local], "cmp_ring00001");
  assert.equal(r.decryptFailed, 0);
  assert.equal(r.applied, 1);
});
