// Dec 2 2026: the workers.dev subdomain moved (cadecollinson64 → omegaramyun).
// Old invite links and stored relay lists must still reach the relay.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as N from "../src/nostr.mjs";

const OLD = "wss://cabal-relay.cadecollinson64.workers.dev";
const NEW = "wss://cabal-relay.omegaramyun.workers.dev";
const mem = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

test("the default relay is at the new address", () => {
  assert.deepEqual([...N.DEFAULT_RELAYS], [NEW]);
});

test("the old relay address is rewritten; other relays are untouched", () => {
  assert.equal(N.renameRelayHost(OLD), NEW);
  assert.equal(N.renameRelayHost(`${OLD}/`), NEW);
  assert.equal(N.normalizeRelayUrl(OLD), NEW);
  assert.equal(N.renameRelayHost("wss://nos.lol"), "wss://nos.lol");
  assert.equal(N.renameRelayHost("not a url"), "not a url");
});

test("stored relay lists and per-ring rendezvous come back with the new address", () => {
  const st = mem({ "cabal.v2.relays": JSON.stringify([OLD, "wss://nos.lol"]), "cabal.v2.rendezvous": JSON.stringify({ cmp_x: [OLD] }) });
  assert.deepEqual(N.loadRelays(st).relays, [NEW, "wss://nos.lol"]);
  assert.deepEqual(N.getRendezvousRelays(st, "cmp_x"), [NEW]);
  assert.deepEqual(N.unionRelays([OLD], [NEW]), [NEW], "old + new dedupe to one");
});

test("an old invite link's relays point at the new address", () => {
  const pubkey = "a".repeat(64);
  const naddr = N.naddrEncode({ identifier: "cabal:cmp_x", pubkey, relays: [OLD] });
  const frag = N.parseCampaignLinkFragment(`https://omegaramyun.github.io/cabal/#c=${naddr}`);
  assert.deepEqual(frag.relays, [NEW]);
});

test("the relay client dials the new address even when handed the old one", async () => {
  const dialled = [];
  class FakeWS { constructor(u) { dialled.push(u); setTimeout(() => this.onerror?.({}), 0); } send() {} close() {} }
  const client = N.createRelayClient({ relays: [OLD], WebSocketImpl: FakeWS, timeoutMs: 50 });
  await client.fetch([{ kinds: [1], limit: 1 }], { waitMs: 50 }).catch(() => {});
  client.close();
  assert.ok(dialled.length > 0);
  assert.ok(dialled.every((u) => u.startsWith(NEW)), dialled.join(","));
});
