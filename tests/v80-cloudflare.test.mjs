// V80v — Cloudflare hosting: the site Worker's config and security headers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROVIDERS } from "../src/ai.mjs";
import { BSKY_API } from "../src/engagement.mjs";
import { CABAL_API } from "../src/api.mjs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const jsonc = (s) => JSON.parse(s.replace(/^\s*\/\/.*$/gm, ""));

test("site Worker is named cabal, never the relay's or the API's name", () => {
  const cfg = jsonc(read("wrangler.jsonc"));
  assert.equal(cfg.name, "cabal");
  assert.equal(cfg.assets.directory, ".");
  assert.equal(cfg.main, undefined, "assets only: no server code");
});

test("non-site folders are kept out of the upload; runtime folders are not", () => {
  const ignore = read(".assetsignore").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  for (const x of [".git", "api", "tests", "node_modules", ".wrangler"]) assert.ok(ignore.includes(x), x);
  for (const x of ["src", "data", "directory", "vendor", "assets", "version.json", "_headers"]) assert.ok(!ignore.includes(x), x);
});

const csp = () => read("_headers").match(/Content-Security-Policy: (.+)/)[1];
const directive = (name) => csp().split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `)).split(/\s+/).slice(1);

test("CSP: only the site's own scripts run", () => {
  assert.deepEqual(directive("script-src"), ["'self'"]);
  assert.deepEqual(directive("object-src"), ["'none'"]);
  assert.deepEqual(directive("frame-ancestors"), ["'none'"]);
});

test("CSP: every host the app calls is allowed", () => {
  const allowed = directive("connect-src");
  const origin = (u) => new URL(u).origin;
  const needed = [
    ...Object.values(PROVIDERS).map((p) => origin(p.base ?? "https://api.anthropic.com")),
    origin(BSKY_API),
  ];
  if (CABAL_API) needed.push(origin(CABAL_API));
  for (const h of needed) assert.ok(allowed.includes(h), `connect-src is missing ${h}`);
  assert.ok(allowed.includes("wss:"), "relays: people can add any wss relay");
  assert.ok(!allowed.some((h) => h.includes("discord")), "Discord is reached only through the cabal-api Worker now");
});

test("version.json is never cached (the update banner depends on it)", () => {
  assert.match(read("_headers"), /\/version\.json\n\s+Cache-Control: no-cache/);
});
