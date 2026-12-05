// Material-style undo toasts replace confirm() dialogs (Dec 5).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { showToast, flushPendingToast } from "../src/nav.mjs";

// Tiny DOM stand-in: enough for showToast.
function fakeDoc() {
  const mk = (tag) => {
    const n = { tagName: tag.toUpperCase(), children: [], attrs: {}, listeners: {}, textContent: "", id: "", className: "",
      classes: new Set(),
      setAttribute(k, v) { this.attrs[k] = v; },
      append(...k) { this.children.push(...k); },
      appendChild(k) { this.children.push(k); },
      addEventListener(t, f) { this.listeners[t] = f; },
      click() { this.listeners.click?.(); } };
    n.classList = { add: (...c) => c.forEach((x) => n.classes.add(x)), remove: (...c) => c.forEach((x) => n.classes.delete(x)), contains: (c) => n.classes.has(c) };
    Object.defineProperty(n, "textContent", { get() { return this._t ?? ""; }, set(v) { this._t = v; if (v === "") this.children = []; } });
    return n;
  };
  const body = mk("body");
  return { body, createElement: mk, querySelector: (sel) => body.children.find((c) => `#${c.id}` === sel) ?? null };
}
const button = (doc) => doc.body.children[0].children.find((c) => c.tagName === "BUTTON");

test("Undo runs onAction and never commits", () => {
  const doc = fakeDoc();
  let undone = 0, committed = 0;
  showToast("Removed @jo.", { doc, durationMs: 60_000, action: { label: "Undo", onAction: () => undone++, onCommit: () => committed++ } });
  assert.equal(button(doc).textContent, "Undo");
  button(doc).click();
  flushPendingToast();
  assert.deepEqual([undone, committed], [1, 0]);
});

test("a change commits when another toast replaces it, so nothing is lost", () => {
  const doc = fakeDoc();
  let committed = 0;
  showToast("Removed @jo.", { doc, durationMs: 60_000, action: { onCommit: () => committed++ } });
  showToast("Link copied", { doc });
  assert.equal(committed, 1);
  flushPendingToast();
  assert.equal(committed, 1, "commits exactly once");
});

test("without a document the change commits straight away", () => {
  let committed = 0;
  showToast("x", { doc: null, action: { onCommit: () => committed++ } });
  assert.equal(committed, 1);
});

test("member and template removal no longer use confirm()", () => {
  const src = readFileSync(new URL("../src/campaign-page.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /globalThis\.confirm\(/);
  assert.match(src, /ctx\.onMemberRemoved\(\{ campaignId: campaign\.id, handle \}\)/, "relay republish still happens, on commit");
});
