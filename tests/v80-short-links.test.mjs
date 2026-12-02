// Dec 2: compact invite links — #j=<id>.<key base64url>[.<relay host>].
import { test } from "node:test";
import assert from "node:assert/strict";
import * as N from "../src/nostr.mjs";
import { shareLinkFor } from "../src/campaign-page.mjs";
import { parseHash } from "../app.js";

const KEY = "f3240af3a8e72e475f3bc457bd82fa572c1a199766646793ca7a1f2a46f0ccf0";
const BASE = "https://cabal.omegaramyun.workers.dev/";
const ring = (extra = {}) => ({ id: "cmp_ul4k8gg9", title: "Da Cabal", key: KEY, members: [], posts: [], ...extra });
const published = (extra = {}) => ring({ nostr: { createdAt: 1764000000, pubkey: N.campaignPubkey(ring()) }, ...extra });

test("base64url round-trips a 32-byte key", () => {
  const b = N.hexToB64url(KEY);
  assert.equal(b.length, 43);
  assert.match(b, /^[A-Za-z0-9_-]+$/);
  assert.equal(N.b64urlToHex(b), KEY);
  assert.equal(N.b64urlToHex("short"), null);
  assert.equal(N.b64urlToHex("bad+chars/"), null);
});

test("compact link: id + key only on the default relay, ~100 chars in all", () => {
  const frag = N.compactLinkFragment(published(), [...N.DEFAULT_RELAYS]);
  assert.equal(frag, `#j=cmp_ul4k8gg9.${N.hexToB64url(KEY)}`);
  assert.ok((BASE + frag).length <= 100, `${(BASE + frag).length} chars`);
  const p = N.parseCampaignLinkFragment(BASE + frag);
  assert.deepEqual([p.campaignId, p.key, p.pubkey, p.relays], ["cmp_ul4k8gg9", KEY, N.campaignPubkey(ring()), []]);
});

test("compact link carries a non-default relay host", () => {
  const frag = N.compactLinkFragment(published(), ["wss://relay.example.org"]);
  assert.match(frag, /\.relay\.example\.org$/);
  assert.deepEqual(N.parseCampaignLinkFragment(frag).relays, ["wss://relay.example.org"]);
});

test("a relay with a port or path falls back to the naddr link", () => {
  assert.match(N.compactLinkFragment(published(), ["wss://relay.example.org:7777"]), /^#c=naddr/);
});

test("bad compact links don't parse", () => {
  assert.equal(N.parseCampaignLinkFragment("#j=cmp_x.notakey"), null);
  assert.equal(N.parseCampaignLinkFragment("#j=bad id!." + N.hexToB64url(KEY)), null);
});

test("old #c= links still parse (naddr and long JSON routes)", () => {
  const naddrFrag = N.campaignLinkFragment(published(), [...N.DEFAULT_RELAYS]);
  assert.equal(N.parseCampaignLinkFragment(naddrFrag).key, KEY);
  assert.equal(parseHash("#j=cmp_x.abc").view, "link");
  assert.equal(parseHash("#c=eyJ").view, "link");
});

test("share link: short by default; payload only when sync is off", () => {
  const pub = shareLinkFor(published(), BASE, [...N.DEFAULT_RELAYS]);
  assert.ok(pub.url.startsWith(`${BASE}#j=`));
  assert.equal(pub.pending, false);
  const local = shareLinkFor(ring(), BASE, [...N.DEFAULT_RELAYS]);
  assert.ok(local.url.startsWith(`${BASE}#j=`), "unpublished ring still shares the short link");
  assert.equal(local.pending, true);
  const off = shareLinkFor(ring(), BASE, []);
  assert.ok(off.url.includes("#c="), "no relays anywhere: the whole ring rides in the link");
  assert.match(off.note, /Sync is off/);
});
