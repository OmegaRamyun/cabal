// Dec 5 — Share buttons for a ring post. Replaces the in-Cabal quote
// composer and its rewrite checker: people write in the platform itself.
// Cabal opens the platform's own composer (a human still taps Post there),
// copies the share link, and records "I shared it". Pure helpers; the ring
// page renders and wires them.

const enc = encodeURIComponent;

/** X status id from a post link, or null. */
export function xStatusId(url) {
  try {
    const u = new URL(url);
    if (!/^(?:www\.|mobile\.)?(?:x|twitter)\.com$/i.test(u.hostname)) return null;
    return u.pathname.match(/\/status(?:es)?\/(\d{5,25})/)?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * The actions for a post: [{ id, label, href? , copy? }].
 * X: Quote (composer with the post attached), Repost, Copy link.
 * Bluesky: Quote, Copy link. Anything else: Open post, Copy link.
 */
export function shareActionsFor(post) {
  const url = String(post?.url ?? "");
  if (!/^https:\/\//.test(url)) return [];
  const out = [];
  const xid = xStatusId(url);
  if (post?.platform === "x" || xid) {
    out.push({ id: "quote", label: "Quote on X", href: `https://x.com/intent/post?url=${enc(url)}` });
    if (xid) out.push({ id: "repost", label: "Repost", href: `https://x.com/intent/retweet?tweet_id=${xid}` });
  } else if (post?.platform === "bluesky" || /^https:\/\/bsky\.app\//.test(url)) {
    out.push({ id: "quote", label: "Quote on Bluesky", href: `https://bsky.app/intent/compose?text=${enc(url)}` });
  } else {
    out.push({ id: "open", label: "Open post", href: url });
  }
  out.push({ id: "copy", label: "Copy link", copy: url });
  return out;
}

/** One-line reminder shown with the buttons (disclosure + own words). */
export const SHARE_HINT = "In your own words, and say you're in a ring.";

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** HTML for a post's share row. `aiOn` adds the optional idea questions button. */
export function shareActionsHtml(post, { aiOn = false } = {}) {
  const acts = shareActionsFor(post);
  if (!acts.length) return "";
  const buttons = acts.map((a) => a.href
    ? `<a class="btn-sm share-act" href="${esc(a.href)}" target="_blank" rel="noopener noreferrer" data-share-act="${a.id}">${esc(a.label)}</a>`
    : `<button type="button" class="btn-sm share-act" data-copy-link="${esc(a.copy)}">${esc(a.label)}</button>`).join("");
  return `<div class="share-row" data-share-post="${esc(post.id)}">
    <div class="share-acts">${buttons}${aiOn ? '<button type="button" class="btn-sm share-act" data-share-ideas>Ideas</button>' : ""}</div>
    <div class="share-done"><button type="button" class="primary btn-sm" data-shared="${esc(post.id)}">I shared it</button><span class="muted share-hint">${esc(SHARE_HINT)}</span></div>
    <ul class="share-ideas" data-share-ideas-out hidden></ul>
  </div>`;
}
