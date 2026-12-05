// V80p/V80s — simplified nav, Settings (donation), Discover list as default.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import * as settings from "../src/settings.mjs";
import * as list from "../src/discover-list.mjs";
import { NAV_TABS } from "../src/nav.mjs";

test("nav is three places: Home, Discover, Settings", () => {
  assert.deepEqual(NAV_TABS.map((t) => [t.id, t.href]), [["home", "#/"], ["discover", "#/campaigns"], ["settings", "#/settings"]]);
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /href="#\/settings" class="nav-item" data-nav="settings"/);
  assert.doesNotMatch(html, /tools-menu|campaigns\.atom/);
});

test("cut modules are gone", () => {
  for (const f of ["gamify", "background", "checklist", "atom", "steam", "templates"]) {
    assert.equal(existsSync(new URL(`../src/${f}.mjs`, import.meta.url)), false, `${f}.mjs removed`);
  }
  // V80q: kickstarter.mjs is back as the Kickstarter ring module, without the calculator.
  const ks = readFileSync(new URL("../src/kickstarter.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(ks, /expectedBackers|expectedRaise|goalCheck|compareCases|PRESETS/);
  const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.doesNotMatch(app, /gamify|checklist\.mount|background\.mount|renderTools/);
});

test("donation: address, lightning URI, QR asset present", () => {
  assert.equal(settings.LIGHTNING_ADDRESS, "snugglymarsh731@walletofsatoshi.com");
  assert.equal(settings.lightningUri(), "lightning:snugglymarsh731@walletofsatoshi.com");
  const svg = readFileSync(new URL(`../${settings.DONATE_QR}`, import.meta.url), "utf8");
  assert.match(svg, /^<svg [^>]*aria-label="QR code for the Lightning address snugglymarsh731@walletofsatoshi\.com"/);
  assert.deepEqual(settings.SECTIONS, ["appearance", "sync", "notify", "ai", "webrings", "about", "donate"]);
  assert.equal(settings.BUY_ME_A_COFFEE, "https://buymeacoffee.com/omegaramyun");
});

test("Discover list: default view, remembered choice, sorting and wording", () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  assert.equal(list.loadView(storage), "list");
  list.saveView(storage, "map");
  assert.equal(list.loadView(storage), "map");
  list.saveView(storage, "bogus");
  assert.equal(list.loadView(storage), "map");
  assert.equal(list.loadView({ getItem: () => { throw new Error("blocked"); } }), "list");
  const g = { nodes: [
    { id: "ring:a", kind: "ring", label: "Alpha", weight: 2 },
    { id: "ring:b", kind: "ring", label: "Beta", weight: 5 },
    { id: "fmt_x", kind: "format", label: "X", weight: 0 },
    { id: "fmt_y", kind: "format", label: "Y", weight: 3 },
  ] };
  const items = list.listItems(g);
  assert.deepEqual(items.rings.map((i) => i.label), ["Beta", "Alpha"]);
  assert.deepEqual(items.formats.map((i) => i.label), ["Y", "X"]);
  assert.equal(items.rings[0].node.id, "ring:b", "keeps the graph node for opening");
  assert.equal(list.describeRing(1), "1 dev in the ring");
  assert.equal(list.describeFormat(0), "not used yet");
  assert.equal(list.describeFormat(2), "used by 2 rings");
  assert.deepEqual(list.listItems(null), { rings: [], formats: [] });
});
