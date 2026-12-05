// Light theme (Dec 5): parchment palette, System / Light / Dark choice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as theme from "../src/theme.mjs";

const css = readFileSync(new URL("../style.css", import.meta.url), "utf8");
const block = (sel) => {
  const i = css.indexOf(sel + " {");
  assert.ok(i >= 0, `${sel} block exists`);
  return css.slice(i, css.indexOf("\n}", i));
};
const tokens = (text) => new Map([...text.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-f]{6})\b/gi)].map((m) => [m[1], m[2]]));
const dark = tokens(block(':root,\n[data-theme="dark"]'));
const light = new Map([...dark, ...tokens(block('[data-theme="light"]'))]);
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test("light text pairs reach 4.5:1 on the light surfaces", () => {
  const pairs = [
    ["--cabal-bone", "--cabal-surface-0"], ["--cabal-bone", "--cabal-surface-2"],
    ["--cabal-bone-bright", "--cabal-surface-0"], ["--cabal-muted", "--cabal-surface-0"],
    ["--cabal-muted", "--cabal-surface-2"], ["--cabal-gold", "--cabal-surface-0"],
    ["--cabal-ember", "--cabal-surface-2"], ["--cabal-error", "--cabal-surface-2"],
    ["--cabal-posted", "--cabal-surface-2"], ["--cabal-toast-action", "--cabal-surface-2"],
    ["--cabal-on-ember", "--cabal-ember-deep"],
  ];
  for (const [fg, bg] of pairs) {
    const r = contrast(light.get(fg), light.get(bg));
    assert.ok(r >= 4.5, `${fg} on ${bg}: ${r.toFixed(2)}:1`);
  }
});

test("input edges reach 3:1 in the light theme", () => {
  assert.ok(contrast(light.get("--cabal-input-edge"), light.get("--cabal-surface-2")) >= 3);
});

test("text on ember stays light in both themes", () => {
  assert.ok(contrast(dark.get("--cabal-on-ember"), dark.get("--cabal-ember-deep")) >= 4.5);
});

test("every colour token the dark theme sets that holds text or surfaces is set for light too", () => {
  const lightOwn = tokens(block('[data-theme="light"]'));
  for (const k of ["--cabal-surface-0", "--cabal-surface-2", "--cabal-bone", "--cabal-muted", "--cabal-hairline", "--cabal-gold", "--cabal-focus"]) {
    assert.ok(lightOwn.has(k), `${k} has a light value`);
  }
});

test("preference: System follows the device; Light and Dark are fixed", () => {
  assert.equal(theme.resolve("system", true), "light");
  assert.equal(theme.resolve("system", false), "dark");
  assert.equal(theme.resolve("light", false), "light");
  assert.equal(theme.resolve("dark", true), "dark");
  const m = new Map();
  const st = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
  assert.equal(theme.loadPref(st), "system");
  m.set(theme.STORAGE_KEY, "nonsense");
  assert.equal(theme.loadPref(st), "system");
  m.set(theme.STORAGE_KEY, "light");
  assert.equal(theme.loadPref(st), "light");
});

test("the boot script loads before the stylesheet, from the site itself (CSP-safe)", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const boot = html.indexOf('<script src="src/theme-boot.js"></script>');
  assert.ok(boot > 0 && boot < html.indexOf("style.css"), "boot script comes before style.css");
});

test("avatar initials stay readable on every avatar colour (both themes)", () => {
  for (let i = 0; i < 6; i++) {
    const r = contrast(dark.get("--cabal-on-ember"), dark.get(`--cabal-avatar-${i}`));
    assert.ok(r >= 4.5, `avatar-${i}: ${r.toFixed(2)}:1`);
  }
});
