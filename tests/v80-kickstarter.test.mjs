// V80q/V80l — Kickstarter rings + per-member tracking links.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as K from "../src/kickstarter.mjs";
import { isListable } from "../src/discovery.mjs";
import { buildMergedCreation, validateRingCreation } from "../src/home.mjs";

const KS = "https://www.kickstarter.com/projects/brassdev/brass-orchard/description?ref=abc#x";

test("Kickstarter URLs: recognised, cleaned, per-member ref tags", () => {
  assert.equal(K.isKickstarterUrl(KS), true);
  assert.equal(K.isKickstarterUrl("https://kickstarter.com/discover"), false);
  assert.equal(K.isKickstarterUrl("http://www.kickstarter.com/projects/a/b"), false);
  assert.equal(K.projectUrl(KS), "https://www.kickstarter.com/projects/brassdev/brass-orchard");
  assert.equal(K.kickstarterLinkFor(KS, "@Jo_Dev"), "https://www.kickstarter.com/projects/brassdev/brass-orchard?ref=cabal-jo_dev");
  assert.equal(K.memberTag("@ weird name!!"), "weird-name");
  assert.equal(K.memberTag(""), "member");
});

test("Steam UTM link per member and ring", () => {
  const u = new URL(K.steamLinkFor("https://store.steampowered.com/app/123/Brass/?snr=1", { title: "Launch Week" }, "@jo"));
  assert.equal(u.pathname, "/app/123/Brass/");
  assert.equal(u.searchParams.get("snr"), null, "old query dropped");
  assert.deepEqual(["utm_source", "utm_medium", "utm_campaign", "utm_content"].map((k) => u.searchParams.get(k)), ["cabal", "ring", "launch-week", "jo"]);
  assert.equal(K.steamLinkFor("https://evil.example/app/1", {}, "@jo"), null);
});

test("trackingLinks lists what the game has", () => {
  const ring = { title: "R", game: { links: { kickstarter: KS, steam: "https://store.steampowered.com/app/9/" } } };
  assert.deepEqual(K.trackingLinks(ring, "@a").map((l) => l.id), ["kickstarter", "steam"]);
  assert.deepEqual(K.trackingLinks({ game: { links: { itch: "https://a.itch.io/b" } } }, "@a"), []);
});

test("phases and countdown from the ring window", () => {
  const start = Date.parse("2026-12-10T17:00:00Z"), end = Date.parse("2026-12-30T17:00:00Z");
  const w = { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
  const H = 3600e3;
  assert.equal(K.phaseFor(null).id, "unset");
  assert.equal(K.phaseFor({ start: w.end, end: w.start }).id, "unset", "end before start");
  assert.equal(K.phaseFor(w, start - 5 * H).id, "prelaunch");
  assert.equal(K.phaseFor(w, start + 10 * H).id, "launch");
  assert.equal(K.phaseFor(w, start + 100 * H).id, "mid");
  assert.equal(K.phaseFor(w, end - 10 * H).id, "final");
  assert.equal(K.phaseFor(w, end + 1).id, "ended");
  assert.equal(K.countdown(w, start - 26 * H), "Launches in 1 day 2 hours");
  assert.equal(K.countdown(w, end - 30 * 60e3), "Ends in 30 minutes");
  assert.equal(K.countdown(w, end + 1), "");
});

test("windowFromInputs validates", () => {
  assert.deepEqual(K.windowFromInputs("2026-12-10T17:00", "2026-12-30T17:00").error, undefined);
  assert.match(K.windowFromInputs("", "2026-12-30T17:00").error, /both/);
  assert.match(K.windowFromInputs("2026-12-30T17:00", "2026-12-10T17:00").error, /after/);
  assert.match(K.windowFromInputs("2026-01-01T00:00", "2026-06-01T00:00").error, /60 days/);
});

test("game form takes a Kickstarter link; it lists the ring", () => {
  assert.deepEqual(validateRingCreation({ gameName: "G", ringName: "R", kickstarter: "https://example.com" }).length, 1);
  const r = buildMergedCreation({ gameName: "G", ringName: "R", kickstarter: KS });
  assert.equal(r.ok, true);
  assert.equal(r.game.links.kickstarter, KS);
  assert.equal(isListable({ game: { links: { kickstarter: KS } }, members: [{}, {}] }), true);
});
