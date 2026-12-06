// Dec 5: share buttons replace the in-Cabal composer and its rewrite checker.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import * as S from "../src/share-actions.mjs";
import { withAssistUrl, planWriteUrl, markPostContributed } from "../src/campaign-page.mjs";

test("X posts: Quote (composer with the post attached), Repost, Copy link (the member's share link)", () => {
  const acts = S.shareActionsFor({ platform: "x", url: "https://x.com/jo/status/1234567890?s=46&t=AbC" });
  assert.deepEqual(acts.map((a) => a.id), ["quote", "repost", "copy"]);
  assert.equal(acts[0].href, "https://x.com/intent/post?url=" + encodeURIComponent("https://x.com/jo/status/1234567890?s=46&t=AbC"));
  assert.equal(acts[1].href, "https://x.com/intent/retweet?tweet_id=1234567890");
  assert.equal(acts[2].copy, "https://x.com/jo/status/1234567890?s=46&t=AbC", "copy keeps X's share parameters");
});

test("Bluesky: Quote and Copy link; anything else: Open post and Copy link", () => {
  assert.deepEqual(S.shareActionsFor({ platform: "bluesky", url: "https://bsky.app/profile/a/post/1" }).map((a) => a.id), ["quote", "copy"]);
  assert.deepEqual(S.shareActionsFor({ platform: "reddit", url: "https://www.reddit.com/r/x/comments/1/a/" }).map((a) => a.id), ["open", "copy"]);
  assert.deepEqual(S.shareActionsFor({ platform: "x", url: "javascript:alert(1)" }), [], "only https links");
});

test("the share row says own words + disclosure in one line, and offers Ideas only with AI on", () => {
  const post = { id: "pst_1", platform: "x", url: "https://x.com/jo/status/1234567890" };
  const html = S.shareActionsHtml(post);
  assert.match(html, /In your own words, and say you're in a ring\./);
  assert.match(html, /data-shared="pst_1"/);
  assert.doesNotMatch(html, /data-share-ideas>/);
  assert.match(S.shareActionsHtml(post, { aiOn: true }), /data-share-ideas>Ideas/);
});

test("the rewrite checker and the in-Cabal composer are gone", () => {
  assert.equal(existsSync(new URL("../src/similarity.mjs", import.meta.url)), false);
  assert.equal(existsSync(new URL("../src/quote-composer.mjs", import.meta.url)), false);
});

test("adding your share link keeps your numbers", () => {
  let c = { id: "cmp_1", posts: [{ id: "pst_1", url: "https://x.com/a/status/1", assists: [] }] };
  c = markPostContributed(c, "pst_1", "@jo", { note: "Shared" });
  c.posts[0].assists[0].stats = { views: 10 };
  const next = withAssistUrl(c, "pst_1", "@JO", "https://x.com/jo/status/2");
  assert.equal(next.posts[0].assists[0].url, "https://x.com/jo/status/2");
  assert.deepEqual(next.posts[0].assists[0].stats, { views: 10 });
  assert.equal(withAssistUrl(next, "pst_1", "@jo", "").posts[0].assists[0].url, undefined);
});

test("a planned post's Write it opens the platform's own empty composer", () => {
  assert.equal(planWriteUrl("x"), "https://x.com/intent/post");
  assert.equal(planWriteUrl("bluesky"), "https://bsky.app/intent/compose");
  assert.equal(planWriteUrl("other"), null);
});
