// V80i/V80j — Engagement: did the ring's posts land?
//
// Two sources, never mixed silently:
//   measured      — Bluesky's free public AppView (no key, no account): like,
//                   repost, quote and reply counts for a recorded bsky.app URL.
//   self-reported — numbers a member types in from their own platform's
//                   analytics (X, Threads, Reddit…), stored on their assist
//                   as `stats` and synced with the ring. Always labelled.
// No scraping, no paid APIs (Cade, Dec 1: "it doesn't cost money").
// Pure helpers first; network in fetchBlueskyStats(); DOM lives in campaign-page.

export const BSKY_API = "https://public.api.bsky.app/xrpc";
export const CACHE_KEY = "cabal.v2.engagement";
export const CACHE_TTL_MS = 30 * 60 * 1000;
export const STAT_FIELDS = Object.freeze(["likes", "reposts", "replies", "views"]);
const MAX_STAT = 1_000_000_000;

/** bsky.app post URL -> { actor, rkey } (actor is a handle or a did), else null. */
export function parseBlueskyUrl(url) {
  try {
    const u = new URL(String(url));
    if (u.protocol !== "https:" || !/^(www\.)?bsky\.app$/i.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/profile\/([^/]+)\/post\/([a-z0-9]+)\/?$/i);
    return m ? { actor: decodeURIComponent(m[1]), rkey: m[2] } : null;
  } catch {
    return null;
  }
}

/** Clean self-reported numbers: non-negative integers, known fields only; null when nothing usable. */
export function cleanStats(input, nowIso) {
  if (!input || typeof input !== "object") return null;
  const out = {};
  for (const k of STAT_FIELDS) {
    const raw = input[k];
    if (raw === "" || raw == null) continue;
    const n = typeof raw === "number" ? raw : Number(String(raw).replace(/[,\s_]/g, ""));
    if (Number.isFinite(n) && n >= 0) out[k] = Math.min(MAX_STAT, Math.floor(n));
  }
  if (!Object.keys(out).length) return null;
  const at = typeof input.at === "string" && !Number.isNaN(Date.parse(input.at)) ? input.at : nowIso;
  return at ? { ...out, at } : out;
}

/** Map an AppView post view to our measured stats shape. */
export function statsFromPostView(view, fetchedAt) {
  if (!view || typeof view !== "object") return null;
  const n = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
  return {
    likes: n(view.likeCount), reposts: n(view.repostCount) + n(view.quoteCount), replies: n(view.replyCount),
    source: "bluesky", at: fetchedAt,
  };
}

/**
 * Totals for a ring, kept apart by source. `measured` maps assist URL ->
 * stats (from fetchBlueskyStats); self-reported numbers come from each
 * assist's `stats`. A Bluesky post with measured numbers never also counts
 * its self-reported ones.
 */
export function ringTotals(campaign, measured = new Map()) {
  const zero = () => ({ posts: 0, likes: 0, reposts: 0, replies: 0, views: 0 });
  const t = { measured: zero(), selfReported: zero(), assists: 0 };
  for (const post of Array.isArray(campaign?.posts) ? campaign.posts : []) {
    for (const a of Array.isArray(post?.assists) ? post.assists : []) {
      t.assists++;
      const m = a?.url ? measured.get(a.url) : null;
      const s = m ?? (a?.stats && typeof a.stats === "object" ? a.stats : null);
      if (!s) continue;
      const bucket = m ? t.measured : t.selfReported;
      bucket.posts++;
      for (const k of STAT_FIELDS) if (Number.isFinite(s[k])) bucket[k] += s[k];
    }
  }
  return t;
}

const fmt = (n) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** One short line for a stats object: "12 likes · 3 reposts · 1 reply". */
export function statsLine(s) {
  if (!s) return "";
  const parts = [];
  const add = (n, one, many) => { if (Number.isFinite(n) && n > 0) parts.push(`${fmt(n)} ${n === 1 ? one : many}`); };
  add(s.views, "view", "views");
  add(s.likes, "like", "likes");
  add(s.reposts, "repost", "reposts");
  add(s.replies, "reply", "replies");
  return parts.length ? parts.join(" · ") : "no engagement yet";
}

/** The ring summary sentence, sources named; "" when there are no numbers yet. */
export function totalsLine(t) {
  const out = [];
  if (t.measured.posts) out.push(`Bluesky (measured, ${t.measured.posts} post${t.measured.posts === 1 ? "" : "s"}): ${statsLine(t.measured)}`);
  if (t.selfReported.posts) out.push(`Self-reported (${t.selfReported.posts} post${t.selfReported.posts === 1 ? "" : "s"}): ${statsLine(t.selfReported)}`);
  return out.join(". ");
}

// ---- cache (localStorage, per viewer) ----
export function readCache(storage, now = Date.now()) {
  try {
    const raw = JSON.parse(storage?.getItem(CACHE_KEY) ?? "{}");
    const out = new Map();
    for (const [url, v] of Object.entries(raw && typeof raw === "object" ? raw : {})) {
      if (v && Number.isFinite(v.t) && now - v.t < CACHE_TTL_MS) out.set(url, v.s);
    }
    return out;
  } catch {
    return new Map();
  }
}
export function writeCache(storage, map, now = Date.now()) {
  try {
    const prev = JSON.parse(storage?.getItem(CACHE_KEY) ?? "{}") || {};
    for (const [url, s] of map) prev[url] = { t: now, s };
    const entries = Object.entries(prev).sort((a, b) => b[1].t - a[1].t).slice(0, 300);
    storage?.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* storage blocked: just refetch next time */ }
}

/**
 * Measured stats for any bsky.app URLs in `urls`. Resolves handles to DIDs,
 * then reads posts 25 at a time. Fails soft: unreachable or unknown posts are
 * simply missing from the result. `fetchImpl` is injectable for tests.
 */
export async function fetchBlueskyStats(urls, { fetchImpl = globalThis.fetch, storage = null, now = Date.now() } = {}) {
  const out = new Map();
  const cached = readCache(storage, now);
  const todo = [];
  for (const url of new Set(urls ?? [])) {
    if (!parseBlueskyUrl(url)) continue;
    if (cached.has(url)) out.set(url, cached.get(url));
    else todo.push(url);
  }
  if (!todo.length || typeof fetchImpl !== "function") return out;
  const getJson = async (path) => {
    try {
      const r = await fetchImpl(`${BSKY_API}/${path}`);
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  };
  const didFor = new Map();
  for (const url of todo) {
    const { actor } = parseBlueskyUrl(url);
    if (actor.startsWith("did:")) { didFor.set(actor, actor); continue; }
    if (didFor.has(actor)) continue;
    const j = await getJson(`com.atproto.identity.resolveHandle?handle=${encodeURIComponent(actor)}`);
    didFor.set(actor, typeof j?.did === "string" ? j.did : null);
  }
  const uriToUrl = new Map();
  for (const url of todo) {
    const { actor, rkey } = parseBlueskyUrl(url);
    const did = didFor.get(actor);
    if (did) uriToUrl.set(`at://${did}/app.bsky.feed.post/${rkey}`, url);
  }
  const uris = [...uriToUrl.keys()];
  const fetchedAt = new Date(now).toISOString();
  const fresh = new Map();
  for (let i = 0; i < uris.length; i += 25) {
    const qs = uris.slice(i, i + 25).map((u) => `uris=${encodeURIComponent(u)}`).join("&");
    const j = await getJson(`app.bsky.feed.getPosts?${qs}`);
    for (const view of Array.isArray(j?.posts) ? j.posts : []) {
      const url = uriToUrl.get(view?.uri);
      const s = url ? statsFromPostView(view, fetchedAt) : null;
      if (s) { out.set(url, s); fresh.set(url, s); }
    }
  }
  if (fresh.size) writeCache(storage, fresh, now);
  return out;
}

/** New campaign with `handle`'s assist on `postId` carrying cleaned self-reported stats (or none when cleared). */
export function withAssistStats(campaign, postId, handle, input, nowIso = new Date().toISOString()) {
  const c = structuredClone(campaign);
  const key = (h) => String(h ?? "").trim().toLowerCase();
  const post = (c.posts ?? []).find((p) => p.id === postId);
  const a = post?.assists?.find((x) => key(x.handle) === key(handle));
  if (!a) return c;
  const stats = cleanStats(input, nowIso);
  if (stats) a.stats = stats; else delete a.stats;
  return c;
}
