// V81 — relay adoption (V80 folded in) + NIP-42 member-key auth seam +
// rendezvous publish + incremental sync.
// Covers the pure helpers and the client seams; mount() persistence is a
// manual check (see tasks/v81-relay-adoption.md) — node --test has no DOM.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as S from "../src/nostr-schnorr.mjs";
import * as N from "../src/nostr.mjs";

const memStore = () => {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    _m: m,
  };
};

const campKP = N.generateCampaignKey();
const memberKP = N.generateCampaignKey();
const mkCampaign = (overrides = {}) => ({
  id: "cmp_v81test01",
  game: "ToonSouls",
  title: "Ring",
  createdBy: "@a",
  members: [{ handle: "@a" }],
  posts: [{
    id: "pst_v81test01",
    author: "@a",
    platform: "x",
    url: "https://example.com/post/1",
    createdAt: "2026-11-26T10:00:00.000Z",
    assists: [],
  }],
  key: campKP.key,
  ...overrides,
});

// Mock relay: OKs every EVENT, never demands AUTH.
class OkWS {
  constructor(url) { this.url = url; setTimeout(() => this.onopen?.(), 0); }
  send(raw) {
    const m = JSON.parse(raw);
    if (m[0] === "EVENT") setTimeout(() => this.onmessage?.({ data: JSON.stringify(["OK", m[1].id, true, ""]) }), 0);
    if (m[0] === "AUTH") setTimeout(() => this.onmessage?.({ data: JSON.stringify(["OK", m[1].id, true, ""]) }), 0);
  }
  close() {}
}
// Mock relay: records every EVENT it receives (backup target).
const recordingClient = (seen) => ({
  publish: async (ev) => { seen.push(ev.id); return { "wss://nos.lol": { ok: true, message: "" } }; },
});
// Mock relay: always unreachable (backup failure path).
const failingClient = () => ({
  publish: async () => ({ "wss://nos.lol": { ok: false, message: "unreachable" } }),
});

// ---- union / adopt-on-success --------------------------------------------
test("unionRelays dedupes and normalizes; invalid entries dropped", () => {
  assert.deepEqual(
    N.unionRelays(["wss://nos.lol", "wss://nos.lol/"], ["wss://nostr.mom", "wss://nos.lol"]),
    ["wss://nos.lol", "wss://nostr.mom"],
  );
  assert.deepEqual(N.unionRelays([], ["not-a-relay", "https://example.com"]), []);
  assert.deepEqual(N.unionRelays(["wss://a.example"], []), ["wss://a.example"]);
  assert.deepEqual(N.unionRelays(null, null), []);
});

test("adoptableRelays keeps only link relays that answered", () => {
  const link = ["wss://nostr.mom", "wss://dead.example", "wss://nos.lol"];
  assert.deepEqual(
    N.adoptableRelays(link, ["wss://nostr.mom", "wss://nos.lol", "wss://other.example"]),
    ["wss://nostr.mom", "wss://nos.lol"],
  );
  assert.deepEqual(N.adoptableRelays(link, []), [], "no answers -> nothing adoptable");
  assert.deepEqual(N.adoptableRelays(link, ["wss://dead.example"]), ["wss://dead.example"]);
});

test("adoptLinkRelays persists only answered relays; dead relay never adopted", () => {
  const st = memStore();
  N.saveRelays(["wss://relay.primal.net"], st);
  const r1 = N.adoptLinkRelays(st, ["wss://nostr.mom", "wss://dead.example"], ["wss://nostr.mom"]);
  assert.deepEqual(r1.added, ["wss://nostr.mom"]);
  assert.deepEqual(r1.relays, ["wss://relay.primal.net", "wss://nostr.mom"]);
  assert.deepEqual(N.loadRelays(st).relays, ["wss://relay.primal.net", "wss://nostr.mom"]);
  // Re-adopting the same link adds nothing new.
  const r2 = N.adoptLinkRelays(st, ["wss://nostr.mom", "wss://dead.example"], ["wss://nostr.mom"]);
  assert.deepEqual(r2.added, []);
  assert.deepEqual(N.loadRelays(st).relays, ["wss://relay.primal.net", "wss://nostr.mom"]);
  // A link carrying ONLY a dead relay adopts nothing and touches nothing.
  const r3 = N.adoptLinkRelays(st, ["wss://dead.example"], []);
  assert.deepEqual(r3.added, []);
  assert.deepEqual(N.loadRelays(st).relays, ["wss://relay.primal.net", "wss://nostr.mom"]);
});

// ---- per-campaign rendezvous persistence ---------------------------------
test("rendezvous relays persist per campaign, normalize, clear on empty", () => {
  const st = memStore();
  assert.deepEqual(N.getRendezvousRelays(st, "cmp_a"), []);
  N.setRendezvousRelays(st, "cmp_a", ["wss://nostr.mom/", "wss://nostr.mom"]);
  assert.deepEqual(N.getRendezvousRelays(st, "cmp_a"), ["wss://nostr.mom"]);
  assert.deepEqual(N.getRendezvousRelays(st, "cmp_b"), [], "other campaigns untouched");
  N.setRendezvousRelays(st, "cmp_b", ["not-a-relay", "wss://nos.lol"]);
  assert.deepEqual(N.getRendezvousRelays(st, "cmp_b"), ["wss://nos.lol"]);
  assert.deepEqual(N.setRendezvousRelays(st, "cmp_a", []), []);
  assert.deepEqual(N.getRendezvousRelays(st, "cmp_a"), []);
  assert.deepEqual(N.getRendezvousRelays(st, "cmp_b"), ["wss://nos.lol"], "clearing one leaves the other");
  // Corrupt map degrades to empty, never throws.
  st.setItem("cabal.v2.rendezvous", "not-json{{{");
  assert.deepEqual(N.getRendezvousRelays(st, "cmp_b"), []);
});

// ---- filters + watermark ---------------------------------------------------
test("filtersForCampaign posts filter drops authors so member-signed posts match; doc filter keeps them", async () => {
  const pk = campKP.pubkey;
  const f = N.filtersForCampaign("cmp_v81test01", pk);
  // Campaign doc / membership doc are still signed by the campaign key.
  assert.deepEqual(f[0].authors, [pk]);
  // Posts/assists: no authors constraint — the `#a` tag scopes the campaign.
  assert.equal("authors" in f[1], false, "authors on the posts filter would miss member-signed posts");
  assert.deepEqual(f[1], { kinds: [78], "#a": [`30078:${pk}:cabal:cmp_v81test01`] });
  // The shape that was missing: a member-signed post, authored by a member
  // key rather than the campaign key. Nothing in the posts filter excludes
  // it now (fetch half); accepting it on merge is Track A's applyRelayEvents
  // membership check (commit 0f0a388) — the two halves ship together.
  const c = mkCampaign();
  const post = { id: "pst_v81member1", author: "@member", platform: "x", url: "https://example.com/post/9", createdAt: "2026-11-26T11:00:00.000Z" };
  const memberPostEv = await N.signEvent(N.postEvent(c, post, { campaignPubkey: pk, createdAt: 1800 }), memberKP.key);
  assert.equal(memberPostEv.pubkey, memberKP.pubkey);
  assert.notEqual(memberPostEv.pubkey, pk);
  assert.equal(N.decodeEvent(memberPostEv).type, "post");
  // A filter WITH authors:[campaign pubkey] would have excluded this event;
  // the shipped filter cannot, by construction (no authors key at all).
  const wouldMatchOldFilter = (ev, filter) =>
    (!filter.authors || filter.authors.includes(ev.pubkey)) && filter["#a"]?.includes(`30078:${pk}:cabal:cmp_v81test01`);
  assert.equal(wouldMatchOldFilter(memberPostEv, { kinds: [78], authors: [pk], "#a": [`30078:${pk}:cabal:cmp_v81test01`] }), false, "old filter missed member posts");
  assert.equal(wouldMatchOldFilter(memberPostEv, f[1]), true, "new filter matches member posts");
});

test("filtersForCampaign includes since/limit only when given", () => {
  const pk = campKP.pubkey;
  const plain = N.filtersForCampaign("cmp_v81test01", pk);
  assert.equal("since" in plain[0], false);
  assert.equal("limit" in plain[0], false);
  assert.equal("since" in plain[1], false);
  const inc = N.filtersForCampaign("cmp_v81test01", pk, { since: 1500, limit: 500 });
  assert.equal(inc[0].since, 1500);
  assert.equal(inc[0].limit, 500);
  assert.equal(inc[1].since, 1500);
  assert.equal(inc[1].limit, 500);
  const partial = N.filtersForCampaign("cmp_v81test01", pk, { since: 0, limit: -3 });
  assert.equal("since" in partial[0], false, "non-positive since/limit are ignored");
  assert.equal("limit" in partial[0], false);
});

test("stampWatermark raises only, preserves nostr fields, ignores junk", () => {
  const c = { id: "cmp_x", nostr: { pubkey: "ab", eventId: "cd", createdAt: 1000, lastSeenAt: 1500 } };
  const raised = N.stampWatermark(c, 2000);
  assert.equal(raised.nostr.lastSeenAt, 2000);
  assert.equal(raised.nostr.createdAt, 1000, "other nostr fields survive");
  assert.equal(raised.nostr.eventId, "cd");
  assert.equal(c.nostr.lastSeenAt, 1500, "pure: input untouched");
  assert.equal(N.stampWatermark(c, 1200).nostr.lastSeenAt, 1500, "never lowers");
  assert.equal(N.stampWatermark(c, 0).nostr.lastSeenAt, 1500);
  assert.equal(N.stampWatermark(c, -5).nostr.lastSeenAt, 1500);
  assert.equal(N.stampWatermark({ id: "cmp_y" }, 42).nostr.lastSeenAt, 42, "no nostr block yet -> created");
  assert.equal(N.lastSeenAt(c), 1500);
  assert.equal(N.lastSeenAt({}), 0);
  assert.equal(N.lastSeenAt(null), 0);
});

test("syncCampaign: first fetch has no watermark, then stamps it and fetches incrementally", async () => {
  const c = mkCampaign();
  const ce = await N.signEvent(N.campaignEvent(c, { createdAt: 2000 }), c.key);
  const captured = [];
  const fakeClient = {
    fetch: async (filters, fetchOpts) => { captured.push({ filters, fetchOpts }); return [ce]; },
  };
  const local = [{ ...c, nostr: { pubkey: campKP.pubkey, createdAt: 1000 } }];
  const r1 = await N.syncCampaign(fakeClient, local, c.id, campKP.pubkey);
  assert.equal("since" in captured[0].filters[0], false, "first fetch: no watermark, full state");
  assert.equal("limit" in captured[0].filters[0], false);
  const synced = r1.campaigns.find((x) => x.id === c.id);
  assert.equal(synced.nostr.lastSeenAt, 2000, "watermark stamped to max created_at seen");
  assert.equal(synced.nostr.createdAt, 2000);
  // Second sync reuses the watermark as since + limit.
  captured.length = 0;
  const r2 = await N.syncCampaign(fakeClient, r1.campaigns, c.id, campKP.pubkey);
  assert.equal(captured[0].filters[0].since, 2000);
  assert.equal(captured[0].filters[0].limit, 500);
  assert.equal(r2.campaigns.find((x) => x.id === c.id).nostr.lastSeenAt, 2000, "watermark holds when nothing newer arrives");
});

test("syncCampaign passes the member signer as fetch auth when supplied", async () => {
  const c = mkCampaign();
  const ce = await N.signEvent(N.campaignEvent(c, { createdAt: 2000 }), c.key);
  const captured = [];
  const fakeClient = { fetch: async (filters, fetchOpts) => { captured.push(fetchOpts); return [ce]; } };
  const signer = async (url, ch) => N.authEvent(url, ch, memberKP.key);
  await N.syncCampaign(fakeClient, [{ ...c, nostr: { pubkey: campKP.pubkey, createdAt: 1000 } }], c.id, campKP.pubkey, { memberSigner: signer });
  assert.equal(captured[0].auth, signer, "memberSigner wins over the campaign key for AUTH");
  captured.length = 0;
  await N.syncCampaign(fakeClient, [{ ...c, nostr: { pubkey: campKP.pubkey, createdAt: 1000 } }], c.id, campKP.pubkey);
  assert.equal(captured[0].auth, c.key, "no memberSigner -> campaign-key auth exactly as before");
});

// ---- backup debounce -------------------------------------------------------
test("backup debounce: publishes coalesce by event id, flush sends once each", async () => {
  const realNow = Date.now;
  Date.now = () => 1794000000000; // freeze created_at so both publishes sign identical events
  try {
    const seen = [];
    const rendezvous = N.createRelayClient({ relays: ["wss://rendezvous.example"], WebSocketImpl: OkWS, timeoutMs: 500 });
    const backup = recordingClient(seen);
    const c = mkCampaign({ id: "cmp_v81debounce" });
    const r1 = await N.publishCampaign(rendezvous, c, { backupClient: backup });
    assert.equal(r1.backup.mode, "debounced");
    assert.equal(N.pendingBackupCount(), 2, "campaign event + post event queued");
    assert.equal(seen.length, 0, "nothing sent to the backup relay before a flush");
    const r2 = await N.publishCampaign(rendezvous, c, { backupClient: backup });
    assert.equal(N.pendingBackupCount(), 2, "identical re-publish coalesces, queue does not grow");
    assert.equal(r2.backup.queued, 2);
    const flushed = await N.flushBackupPublishes(backup);
    assert.equal(flushed.flushed, 2, "one flush sends each queued event once");
    assert.equal(seen.length, 2);
    assert.equal(new Set(seen).size, 2);
    assert.equal(N.pendingBackupCount(), 0);
    rendezvous.close();
  } finally {
    Date.now = realNow;
  }
});

test("backup 'never' skips the queue; 'now' sends immediately; failed flush re-queues", async () => {
  const rendezvous = N.createRelayClient({ relays: ["wss://rendezvous.example"], WebSocketImpl: OkWS, timeoutMs: 500 });
  const before = N.pendingBackupCount();
  const cNever = mkCampaign({ id: "cmp_v81never" });
  const rNever = await N.publishCampaign(rendezvous, cNever, { backup: "never" });
  assert.equal(rNever.backup.mode, "never");
  assert.equal(N.pendingBackupCount(), before, "nothing queued");

  const seen = [];
  const backup = recordingClient(seen);
  const cNow = mkCampaign({ id: "cmp_v81now" });
  const rNow = await N.publishCampaign(rendezvous, cNow, { backup: "now", backupClient: backup });
  assert.equal(rNow.backup.mode, "now");
  assert.equal(rNow.backup.sent, 2);
  assert.equal(seen.length, 2, "sent immediately, no queue involved");
  assert.equal(N.pendingBackupCount(), before);

  // Debounced queue + unreachable backup: flush keeps the events.
  const cFail = mkCampaign({ id: "cmp_v81fail" });
  await N.publishCampaign(rendezvous, cFail, { backupClient: backup });
  assert.equal(N.pendingBackupCount(), before + 2);
  const failed = await N.flushBackupPublishes(failingClient());
  assert.equal(failed.flushed, 0);
  assert.equal(N.pendingBackupCount(), before + 2, "failed events re-queued, not dropped");
  const ok = await N.flushBackupPublishes(backup);
  assert.equal(ok.flushed, 2);
  assert.equal(N.pendingBackupCount(), before);
  rendezvous.close();
});

test("flushBackupPublishes with no client keeps the queue", async () => {
  const rendezvous = N.createRelayClient({ relays: ["wss://rendezvous.example"], WebSocketImpl: OkWS, timeoutMs: 500 });
  const before = N.pendingBackupCount();
  const c = mkCampaign({ id: "cmp_v81noclient" });
  await N.publishCampaign(rendezvous, c, { backupClient: null });
  assert.equal(N.pendingBackupCount(), before + 2);
  assert.deepEqual(await N.flushBackupPublishes(null), { flushed: 0, results: [] });
  assert.equal(N.pendingBackupCount(), before + 2);
  const seen = [];
  assert.equal((await N.flushBackupPublishes(recordingClient(seen))).flushed, 2);
  assert.equal(N.pendingBackupCount(), before);
  rendezvous.close();
});

// ---- member-key AUTH seam ---------------------------------------------------
test("publishCampaign AUTHs with the member signer, not the campaign key", async () => {
  const sent = [];
  let authed = false;
  class StrictWS {
    constructor(url) { this.url = url; setTimeout(() => this.onopen?.(), 0); }
    send(raw) {
      const m = JSON.parse(raw);
      sent.push(m);
      if (m[0] === "AUTH") setTimeout(() => { authed = true; this.onmessage?.({ data: JSON.stringify(["OK", m[1].id, true, ""]) }); }, 0);
      if (m[0] === "EVENT") {
        if (authed) setTimeout(() => this.onmessage?.({ data: JSON.stringify(["OK", m[1].id, true, ""]) }), 0);
        else setTimeout(() => {
          this.onmessage?.({ data: JSON.stringify(["OK", m[1].id, false, "auth-required: please authenticate"]) });
          this.onmessage?.({ data: JSON.stringify(["AUTH", "challenge-member"]) });
        }, 0);
      }
    }
    close() {}
  }
  const signer = async (relayUrl, challenge) => N.authEvent(relayUrl, challenge, memberKP.key);
  const client = N.createRelayClient({ relays: ["wss://relay.example"], WebSocketImpl: StrictWS, timeoutMs: 500 });
  const res = await N.publishCampaign(client, mkCampaign({ id: "cmp_v81member" }), { memberSigner: signer, backup: "never" });
  assert.equal(res[0].relays["wss://relay.example"].ok, true);
  const authMsgs = sent.filter((m) => m[0] === "AUTH");
  assert.equal(authMsgs.length, 1, "exactly one AUTH answer (memoized per connection)");
  assert.equal(authMsgs[0][1].kind, 22242);
  assert.equal(authMsgs[0][1].pubkey, memberKP.pubkey, "AUTH proves the MEMBER key, not the campaign key");
  assert.notEqual(authMsgs[0][1].pubkey, campKP.pubkey);
  assert.equal(await N.verifyEvent(authMsgs[0][1]), true);
  client.close();
});

test("publishCampaign without a member signer AUTHs with the campaign key (unchanged fallback)", async () => {
  const sent = [];
  let authed = false;
  class StrictWS {
    constructor(url) { this.url = url; setTimeout(() => this.onopen?.(), 0); }
    send(raw) {
      const m = JSON.parse(raw);
      sent.push(m);
      if (m[0] === "AUTH") setTimeout(() => { authed = true; this.onmessage?.({ data: JSON.stringify(["OK", m[1].id, true, ""]) }); }, 0);
      if (m[0] === "EVENT") {
        if (authed) setTimeout(() => this.onmessage?.({ data: JSON.stringify(["OK", m[1].id, true, ""]) }), 0);
        else setTimeout(() => {
          this.onmessage?.({ data: JSON.stringify(["OK", m[1].id, false, "auth-required: please authenticate"]) });
          this.onmessage?.({ data: JSON.stringify(["AUTH", "challenge-campaign"]) });
        }, 0);
      }
    }
    close() {}
  }
  const client = N.createRelayClient({ relays: ["wss://relay.example"], WebSocketImpl: StrictWS, timeoutMs: 500 });
  const res = await N.publishCampaign(client, mkCampaign({ id: "cmp_v81fallback" }), { backup: "never" });
  assert.equal(res[0].relays["wss://relay.example"].ok, true);
  const authEv = sent.find((m) => m[0] === "AUTH")[1];
  assert.equal(authEv.pubkey, campKP.pubkey, "fallback is the campaign key, exactly as before V81");
  client.close();
});

// ---- mount() adoption notice + persistent client --------------------------
// Minimal fake DOM (same pattern as tests/v23-quote-composer.test.mjs):
// createElement/append/setAttribute/addEventListener/replaceChildren.
class FakeEl {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this._text = "";
  }
  get textContent() {
    return this._text + this.children.map((c) => (typeof c.textContent === "string" ? c.textContent : "")).join("");
  }
  set textContent(v) { this._text = String(v ?? ""); this.children = []; }
  append(...kids) {
    for (const k of kids) {
      if (typeof k === "string") { this.children.push({ textContent: k }); continue; }
      k.parent = this;
      this.children.push(k);
    }
    return this;
  }
  appendChild(k) { return this.append(k); }
  replaceChildren(...kids) { this.children = []; return this.append(...kids); }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  dispatch(type) { for (const fn of this.listeners[type] ?? []) fn({ type, target: this }); }
  find(pred) {
    if (pred(this)) return this;
    for (const c of this.children) {
      if (typeof c.find === "function") { const hit = c.find(pred); if (hit) return hit; }
    }
    return null;
  }
}
class FakeDoc { createElement(tag) { return new FakeEl(tag, this); } }

test("mount() renders a one-shot adoption notice when ctx.adoptionNotice is set", () => {
  const doc = new FakeDoc();
  const root = new FakeEl("div", doc);
  const c = mkCampaign();
  const notice = "Added wss://nostr.mom from this invite — remove it anytime in Relays.";
  const h = N.mount(root, { campaign: c, getCampaigns: () => [c], storage: memStore(), adoptionNotice: notice });
  const found = root.find((el) => el.tagName === "P" && el.className === "sync-notice");
  assert.ok(found, "notice paragraph rendered");
  assert.equal(found.textContent, notice);
  assert.equal(found.attributes.role, "status");
  h.destroy();
  // Without the notice, no sync-notice line renders.
  const root2 = new FakeEl("div", doc);
  const h2 = N.mount(root2, { campaign: c, getCampaigns: () => [c], storage: memStore() });
  assert.equal(root2.find((el) => el.className === "sync-notice"), null);
  h2.destroy();
});

test("mount() reuses one client across Fetch clicks and closes it on destroy", async () => {
  const doc = new FakeDoc();
  const root = new FakeEl("div", doc);
  const st = memStore();
  N.saveRelays(["wss://rendezvous.example"], st);
  const created = [];
  const closed = [];
  class CountingWS {
    constructor(url) { this.url = url; created.push(url); setTimeout(() => this.onopen?.(), 0); }
    send(raw) {
      const m = JSON.parse(raw);
      if (m[0] === "REQ") setTimeout(() => this.onmessage?.({ data: JSON.stringify(["EOSE", m[1]]) }), 0);
    }
    close() { closed.push(this.url); }
  }
  const c = mkCampaign();
  const h = N.mount(root, {
    campaign: c, getCampaigns: () => [c], storage: st,
    WebSocketImpl: CountingWS, onMerged: () => {},
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fetchBtn = () => root.find((el) => el.tagName === "BUTTON" && el.textContent === "Fetch updates");
  assert.ok(fetchBtn(), "Fetch updates button rendered");
  fetchBtn().dispatch("click");
  await sleep(50);
  assert.equal(created.length, 1, "first Fetch constructs one client");
  fetchBtn().dispatch("click");
  await sleep(50);
  assert.equal(created.length, 1, "second Fetch reuses the same client — no fresh connection");
  h.destroy();
  assert.deepEqual(closed, ["wss://rendezvous.example"], "destroy closes the owned client");
});

// ---- no polling anywhere ----------------------------------------------------
test("nostr.mjs has no heartbeat or presence polling", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/nostr.mjs", import.meta.url), "utf8");
  assert.equal(/setInterval/.test(src), false, "no setInterval anywhere in nostr.mjs");
  assert.equal(/heartbeat/i.test(src), false);
  assert.equal(/presence/i.test(src), false);
});
