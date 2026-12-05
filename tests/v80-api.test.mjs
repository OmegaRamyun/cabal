import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as tags from "../api/src/tags.js";
import worker, { handleTags } from "../api/src/index.js";

const fx = JSON.parse(readFileSync(new URL("./fixtures/steam-413150.json", import.meta.url)));
const jsonRes = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
const steamFetch = async (url) => (url.includes("GetItems") ? jsonRes(fx.getItems) : url.includes("GetTagList") ? jsonRes(fx.tagList) : jsonRes({}, 404));
const ITCH_HTML = `<html><head><meta property="og:title" content="Brass Orchard"></head><body><table><tr><td>Genre</td><td><a href="https://itch.io/games/genre-simulation">Simulation</a></td></tr>
<tr><td>Tags</td><td><a href="https://itch.io/games/tag-cozy">Cozy</a>, <a href="https://itch.io/games/tag-farming">Farming</a>, <a href="https://itch.io/games/tag-pixel-art">Pixel Art</a></td></tr></table></body></html>`;

test("store link parsing", () => {
  assert.equal(tags.steamAppId("https://store.steampowered.com/app/413150/Stardew_Valley/"), 413150);
  assert.equal(tags.steamAppId("https://evil.example/app/1/"), null);
  assert.equal(tags.itchGameUrl("https://Maker.itch.io/brass-orchard?x=1"), "https://maker.itch.io/brass-orchard");
  assert.equal(tags.itchGameUrl("https://itch.io/games"), null);
  assert.equal(tags.itchGameUrl("http://maker.itch.io/game"), null);
});

test("Steam official API (live fixture) gives weighted tag names", async () => {
  const r = await tags.tagsFor("https://store.steampowered.com/app/413150/", { fetchImpl: steamFetch });
  assert.equal(r.source, "steam");
  assert.equal(r.name, "Stardew Valley");
  assert.equal(r.tags[0], "farming sim");
  assert.ok(r.tags.includes("pixel graphics"));
  assert.ok(r.tags.length <= tags.MAX_TAGS);
});

test("Steam falls back to SteamSpy", async () => {
  const f = async (url) => (url.includes("steamspy") ? jsonRes({ name: "X", tags: { Roguelike: 50, Cozy: 90 } }) : jsonRes({}, 500));
  const r = await tags.tagsFor("https://store.steampowered.com/app/1/", { fetchImpl: f });
  assert.deepEqual([r.source, r.tags], ["steamspy", ["cozy", "roguelike"]]);
});

test("itch page tags", async () => {
  const r = await tags.tagsFor("https://maker.itch.io/brass-orchard", { fetchImpl: async () => new Response(ITCH_HTML) });
  assert.deepEqual([r.name, r.source, r.tags], ["Brass Orchard", "itch", ["simulation", "cozy", "farming", "pixel art"]]);
  assert.match((await tags.tagsFor("https://example.com")).error, /Steam store link/);
});

test("overlap is Jaccard on normalised tags", () => {
  assert.equal(tags.overlap(["Cozy", "Pixel Art"], ["cozy", "roguelike"]), 1 / 3);
  assert.equal(tags.overlap([], ["a"]), 0);
});

test("/tags: readable from any site (public data, no credentials), 422 on bad links", async () => {
  const ok = await handleTags(new Request("https://api.test/tags?url=https://store.steampowered.com/app/413150/", { headers: { origin: "https://cabal.omegaramyun.workers.dev" } }), { fetchImpl: steamFetch, cache: null });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("access-control-allow-origin"), "*");
  assert.equal(ok.headers.get("access-control-allow-credentials"), null);
  const bad = await handleTags(new Request("https://api.test/tags?url=https://example.com"), { cache: null });
  assert.equal(bad.status, 422);
  assert.equal(bad.headers.get("access-control-allow-origin"), "*", "errors are readable too, so the app can show them");
  const pre = await worker.fetch(new Request("https://api.test/tags", { method: "OPTIONS", headers: { origin: "https://anywhere.example" } }), {}, {});
  assert.equal(pre.headers.get("access-control-allow-origin"), "*");
});

test("worker never uses the relay's name", () => {
  const toml = readFileSync(new URL("../api/wrangler.toml", import.meta.url), "utf8");
  assert.match(toml, /^name = "cabal-api"$/m);
  assert.doesNotMatch(toml, /^name = "cabal-relay"/m);
});

test("worker routes: health, 404, and the retired bot route is gone", async () => {
  assert.equal(await (await worker.fetch(new Request("https://api.test/"), {}, {})).text(), "cabal-api ok");
  assert.equal((await worker.fetch(new Request("https://api.test/nope"), {}, {})).status, 404);
  assert.equal((await worker.fetch(new Request("https://api.test/discord", { method: "POST", body: "{}" }), {}, {})).status, 404);
  assert.equal((await worker.fetch(new Request("https://api.test/telegram", { method: "POST", body: "{}" }), {}, {})).status, 404);
});
