// V80f/g/h — optional AI helpers: key-only, questions not copy, tag suggestions.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as A from "../src/ai.mjs";

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };

test("off without a key; save / load / forget", () => {
  const s = mem();
  assert.equal(A.isOn(s), false);
  assert.equal(A.saveAi(s, { provider: "nope", key: "k" }), false);
  assert.equal(A.saveAi(s, { provider: "gemini", key: "  " }), false);
  assert.equal(A.saveAi(s, { provider: "gemini", key: " abc ", model: "" }), true);
  assert.deepEqual(A.loadAi(s), { provider: "gemini", key: "abc", model: A.PROVIDERS.gemini.model });
  A.forgetAi(s);
  assert.equal(A.isOn(s), false);
});

test("idea prompt forbids writing the post; parseQuestions keeps only real questions", () => {
  const p = A.ideaPrompt({ game: { name: "Brass Orchard", tags: ["cozy"] } }, { text: "Brass Orchard is out now on Steam, go play it today" });
  assert.match(p, /Do NOT write the post/);
  assert.match(p, /never to be quoted/);
  const original = "Brass Orchard is out now on Steam, go play it today";
  const out = A.parseQuestions([
    "1. What surprised you the first time you played it?",
    "- Here's a draft: Brass Orchard is great!",
    "\"Which tool did you reach for most?\"",
    "Did you know brass orchard is out now on steam go play it?",
    "Short?",
    "What would you tell a friend who loves cozy farming sims about this one?",
    "What did the music make you feel during the first rainy night?",
  ].join("\n"), original);
  assert.deepEqual(out, [
    "What surprised you the first time you played it?",
    "Which tool did you reach for most?",
    "What would you tell a friend who loves cozy farming sims about this one?",
  ]);
  assert.equal(A.quotesOriginal("so brass orchard is out now on steam huh", original), true);
  assert.equal(A.quotesOriginal("brass orchard is out", original), false);
});

test("tag suggestions parse and clean", () => {
  const reply = "Sure!\n```json\n" + JSON.stringify({ tags: ["Cozy", "#farming sim", "pixel-art", "cozy", "a very long tag with many words", "x".repeat(40)] }) + "\n```";
  assert.deepEqual(A.parseTags(reply), ["cozy", "farming sim", "pixel-art"]);
  assert.deepEqual(A.parseTags("no json"), []);
  assert.match(A.tagPrompt("text"), /Do not invent/);
});

test("complete: OpenAI-style and Anthropic calls, plain-English errors", async () => {
  const s = mem();
  await assert.rejects(A.complete("hi", { storage: s }), /add an AI key/);
  A.saveAi(s, { provider: "groq", key: "gk" });
  let seen;
  const ok = async (url, init) => { seen = { url, init }; return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: "What?" } }] }) }; };
  assert.equal(await A.complete("hi", { storage: s, fetchImpl: ok }), "What?");
  assert.equal(seen.url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(seen.init.headers.authorization, "Bearer gk");
  A.saveAi(s, { provider: "anthropic", key: "ak" });
  const anth = async (url, init) => { seen = { url, init }; return { ok: true, status: 200, text: async () => JSON.stringify({ content: [{ type: "text", text: "Q?" }] }) }; };
  assert.equal(await A.complete("hi", { storage: s, fetchImpl: anth }), "Q?");
  assert.equal(seen.init.headers["anthropic-dangerous-direct-browser-access"], "true");
  const bad = async () => ({ ok: false, status: 401, text: async () => JSON.stringify({ error: { message: "invalid key" } }) });
  await assert.rejects(A.complete("hi", { storage: s, fetchImpl: bad }), /HTTP 401: invalid key\. Check the API key/);
  const down = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(A.complete("hi", { storage: s, fetchImpl: down }), /cannot connect to Anthropic/);
  await assert.rejects(A.suggestTags("too short", { storage: s, fetchImpl: ok }), /Paste more/);
});
