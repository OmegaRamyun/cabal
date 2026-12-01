// V80n — planner: ring post calendar, personal done state, reminders, sync.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as P from "../src/planner.mjs";
import { dueToFire } from "../src/reminders.mjs";
import * as nostr from "../src/nostr.mjs";

const NOW = Date.parse("2026-12-05T12:00:00Z");
const H = 3600e3;
const iso = (t) => new Date(t).toISOString();
let n = 0;
const rand = () => ((n = (n * 9301 + 49297) % 233280) / 233280);

test("cleanPlan validates, sorts, caps", () => {
  const plan = P.cleanPlan([
    { id: "pln_bbbbbbbb", at: iso(NOW + 2 * H), platform: "bluesky", note: "  two   " },
    { id: "pln_aaaaaaaa", at: iso(NOW + H), platform: "myspace", note: "x".repeat(300) },
    { id: "pln_aaaaaaaa", at: iso(NOW), platform: "x" },
    { id: "bad", at: iso(NOW) }, { id: "pln_cccccccc", at: "nope" }, null,
  ]);
  assert.deepEqual(plan.map((s) => [s.id, s.platform]), [["pln_aaaaaaaa", "other"], ["pln_bbbbbbbb", "bluesky"]]);
  assert.equal(plan[0].note.length, P.NOTE_MAX);
  assert.equal(plan[1].note, "two");
  assert.deepEqual(P.cleanPlan("nope"), []);
});

test("addSlot / removeSlot", () => {
  const ring = { id: "cmp_1", plan: [] };
  assert.match(P.addSlot(ring, { at: "" }, { now: NOW }).error, /date/);
  assert.match(P.addSlot(ring, { at: iso(NOW - 5 * H) }, { now: NOW }).error, /passed/);
  const { ring: r1, error } = P.addSlot(ring, { at: iso(NOW + H), platform: "x", note: "Launch" }, { now: NOW, id: "pln_slot0001" });
  assert.equal(error, null);
  assert.equal(r1.plan.length, 1);
  assert.equal(ring.plan.length, 0, "input untouched");
  assert.equal(P.removeSlot(r1, "pln_slot0001").plan.length, 0);
});

test("Kickstarter suggestions skip the past and clashes", () => {
  const w = { start: iso(NOW + 48 * H), end: iso(NOW + 30 * 24 * H) };
  const sug = P.kickstarterSlots(w, { now: NOW });
  assert.equal(sug.length, 6);
  assert.equal(P.kickstarterSlots(w, { now: NOW + 47 * H }).length, 5, "the day-before reminder has passed");
  assert.deepEqual(P.kickstarterSlots({}, { now: NOW }), []);
  const { ring, added } = P.addSuggested({ id: "r", plan: [] }, sug, { now: NOW, rand });
  assert.equal(added, 6);
  assert.equal(P.addSuggested(ring, sug, { now: NOW, rand }).added, 0, "no duplicates");
});

test("agenda, done state, reminders", () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const ring = { id: "cmp_1", title: "R", plan: [
    { id: "pln_overdue1", at: iso(NOW - 2 * H), platform: "x", note: "late" },
    { id: "pln_soon0001", at: iso(NOW + 30 * 60e3), platform: "x", note: "soon" },
    { id: "pln_later001", at: iso(NOW + 10 * 24 * H), platform: "x", note: "too far" },
    { id: "pln_ancient1", at: iso(NOW - 3 * 24 * H), platform: "x", note: "old" },
  ] };
  let done = P.loadDone(storage);
  assert.deepEqual(P.agenda([ring], done, NOW).map((x) => [x.slot.id, x.overdue]), [["pln_overdue1", true], ["pln_soon0001", false]]);
  done = P.setDone(storage, "cmp_1", "pln_overdue1");
  assert.equal(P.agenda([ring], done, NOW)[0].done, true);
  const fire = dueToFire([ring], done, new Set(), NOW, NOW + H);
  assert.deepEqual(fire.map((x) => x.slot.id), ["pln_soon0001"]);
  assert.equal(dueToFire([ring], done, new Set(["cmp_1:pln_soon0001"]), NOW, NOW + H).length, 0, "fires once");
  assert.equal(P.whenLabel(NOW + 90 * 60e3, NOW), "in 2 h");
  assert.equal(P.whenLabel(NOW - 5 * 60e3, NOW), "5 min ago");
});

test("plan rides in the ring doc and is validated on sync", async () => {
  const key = nostr.generateCampaignKey().key;
  const ring = { id: "cmp_plan0001", title: "R", key, members: [], posts: [], createdAt: iso(NOW),
    plan: [{ id: "pln_slot0001", at: iso(NOW + H), platform: "bluesky", note: "Launch" }, { id: "evil", at: "x" }] };
  const published = [];
  const client = { publish: async (ev) => { published.push(ev); return { "wss://r": { ok: true } }; }, fetch: async () => published };
  await nostr.publishCampaign(client, ring, { backup: "never" });
  const res = await nostr.syncCampaign(client, [{ id: ring.id, key }], ring.id, nostr.campaignPubkey(ring));
  assert.deepEqual(res.campaigns.find((c) => c.id === ring.id).plan, [{ id: "pln_slot0001", at: iso(NOW + H), platform: "bluesky", note: "Launch" }]);
});
