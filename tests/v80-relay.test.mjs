// V80c — Cabal relay core (relay/src/core.mjs): policy, AUTH, filters, SQL, replaceable, rate limit.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as R from "../relay/src/core.mjs";
import * as nostr from "../src/nostr.mjs";

const SK = nostr.generateCampaignKey().key;
const NOW = 1_800_000_000;
const sign = (t) => nostr.signEvent({ created_at: NOW, tags: [["t", "cabal"]], content: "{}", ...t }, SK);

test("policy: only Cabal kinds with t=cabal, sane sizes, campaign d tag", async () => {
  assert.equal(R.policyError(await sign({ kind: 78 }), NOW), null);
  assert.equal(R.policyError(await sign({ kind: 30078, tags: [["d", "cabal:cmp_1"], ["t", "cabal"]] }), NOW), null);
  assert.match(R.policyError(await sign({ kind: 1 }), NOW), /^blocked:/);
  assert.match(R.policyError(await sign({ kind: 78, tags: [] }), NOW), /t=cabal/);
  assert.match(R.policyError(await sign({ kind: 30078, tags: [["d", "other"], ["t", "cabal"]] }), NOW), /d=cabal/);
  assert.match(R.policyError(await sign({ kind: 78, content: "x".repeat(R.LIMITS.maxContentLength + 1) }), NOW), /too long/);
  assert.match(R.policyError(await sign({ kind: 78, created_at: NOW + 3600 }), NOW), /future/);
  assert.match(R.policyError({ id: "x" }, NOW), /^invalid:/);
  const ev = await sign({ kind: 78 });
  assert.equal(await R.verifySig(ev), true);
  assert.equal(await R.verifySig({ ...ev, content: "{\"tampered\":1}" }), false);
});

test("AUTH: challenge, relay host, time window, signature", async () => {
  const ev = await nostr.authEvent("wss://cabal-relay.example.workers.dev", "chal-1", SK);
  const nowSec = ev.created_at;
  assert.equal(await R.authError(ev, { challenge: "chal-1", host: "cabal-relay.example.workers.dev", nowSec }), null);
  assert.match(await R.authError(ev, { challenge: "other", host: "cabal-relay.example.workers.dev", nowSec }), /challenge/);
  assert.match(await R.authError(ev, { challenge: "chal-1", host: "evil.example", nowSec }), /another relay/);
  assert.match(await R.authError(ev, { challenge: "chal-1", host: "cabal-relay.example.workers.dev", nowSec: nowSec + 3600 }), /too old/);
  assert.match(await R.authError(await sign({ kind: 78 }), { challenge: "chal-1", host: "", nowSec: NOW }), /22242/);
});

test("filters: cleaning, matching and SQL agree", async () => {
  const ev = await sign({ kind: 30078, tags: [["d", "cabal:cmp_1"], ["t", "cabal"], ["t", "cabal:format:fmt_abcdefgh"]] });
  const f = R.cleanFilter({ kinds: [30078], "#t": ["cabal:format:fmt_abcdefgh"], authors: [ev.pubkey, "nothex"], limit: 99999, junk: 1 });
  assert.deepEqual(f.authors, [ev.pubkey], "invalid authors dropped");
  assert.equal(f.limit, R.LIMITS.maxLimit, "limit capped");
  assert.equal("junk" in f, false);
  assert.equal(R.matchFilter(ev, f), true);
  assert.equal(R.matchFilter(ev, R.cleanFilter({ "#d": ["cabal:other"] })), false);
  assert.equal(R.matchFilter(ev, R.cleanFilter({ since: NOW + 1 })), false);
  const q = R.buildQuery(f);
  assert.match(q.sql, /e\.pubkey IN \(\?\)/);
  assert.match(q.sql, /EXISTS \(SELECT 1 FROM tags t WHERE t\.event_id = e\.id AND t\.name = \? AND t\.value IN \(\?\)\)/);
  assert.deepEqual(q.params, [ev.pubkey, 30078, "t", "cabal:format:fmt_abcdefgh", R.LIMITS.maxLimit]);
  assert.equal(R.buildQuery(R.cleanFilter({ ids: [] })), null, "empty id list matches nothing");
  assert.equal(R.cleanFilter("nope"), null);
  assert.deepEqual(R.indexTags(ev), [["d", "cabal:cmp_1"], ["t", "cabal"], ["t", "cabal:format:fmt_abcdefgh"]]);
});

test("replaceable campaign docs and rate limiting", () => {
  const ev = { kind: 30078, created_at: 10, id: "b".repeat(64) };
  assert.equal(R.replaceDecision(ev, null), "insert");
  assert.equal(R.replaceDecision(ev, { created_at: 9, id: "c".repeat(64) }), "replace");
  assert.equal(R.replaceDecision(ev, { created_at: 11, id: "c".repeat(64) }), "stale");
  assert.equal(R.replaceDecision(ev, { created_at: 10, id: "c".repeat(64) }), "replace", "tie: lower id wins");
  assert.equal(R.replaceDecision({ ...ev, kind: 78 }, { created_at: 99, id: "0" }), "insert");
  let st = null, ok;
  for (let i = 0; i < 3; i++) [ok, st] = R.rateCheck(st, 600, 3);
  assert.equal(ok, true);
  [ok, st] = R.rateCheck(st, 600, 3);
  assert.equal(ok, false, "4th in the same minute refused");
  [ok, st] = R.rateCheck(st, 660, 3);
  assert.equal(ok, true, "new minute resets");
});
