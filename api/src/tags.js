// cabal-api — store tags for matchmaking.
//
// Steam: the official public store API (no key needed, checked live Dec 1 2026):
//   IStoreBrowseService/GetItems  → { tags: [{ tagid, weight }], name }
//   IStoreService/GetTagList      → { tags: [{ tagid, name }] }
// with SteamSpy's appdetails as a fallback (its `tags` is { name: votes }).
// itch.io: the game's public page; tags are its `itch.io/games/tag-…` links.
// Only reads public pages, one page per request a person made. No crawling.

const STEAM_API = "https://api.steampowered.com";
export const MAX_TAGS = 20;
const UA = "cabal-api (+https://cabal.cadecollinson64.workers.dev/)";

export function steamAppId(url) {
  try {
    const u = new URL(String(url));
    if (!/(^|\.)steampowered\.com$|(^|\.)steamcommunity\.com$/i.test(u.hostname)) return null;
    const m = u.pathname.match(/\/app\/(\d{1,10})(\/|$)/);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/** https://<creator>.itch.io/<game> → canonical URL, else null. */
export function itchGameUrl(url) {
  try {
    const u = new URL(String(url));
    if (u.protocol !== "https:" || !/^[a-z0-9-]{1,63}\.itch\.io$/i.test(u.hostname)) return null;
    const slug = u.pathname.split("/").filter(Boolean)[0];
    if (!slug || !/^[a-z0-9_-]{1,100}$/i.test(slug)) return null;
    return `https://${u.hostname.toLowerCase()}/${slug}`;
  } catch {
    return null;
  }
}

export const normTag = (t) => String(t ?? "").toLowerCase().replace(/&amp;/g, "&").replace(/\s+/g, " ").trim().slice(0, 40);
const uniq = (list) => [...new Set(list.map(normTag).filter(Boolean))].slice(0, MAX_TAGS);

/** Names for GetItems tags (by weight) using a GetTagList response. */
export function steamTagsFromApi(itemsJson, tagListJson) {
  const item = itemsJson?.response?.store_items?.[0];
  if (!item || item.success !== 1) return null;
  const names = new Map((tagListJson?.response?.tags ?? []).map((t) => [t.tagid, t.name]));
  const tags = (item.tags ?? []).slice().sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0)).map((t) => names.get(t.tagid)).filter(Boolean);
  return { name: String(item.name ?? ""), tags: uniq(tags) };
}

/** SteamSpy appdetails → { name, tags } (tags sorted by votes). */
export function steamTagsFromSpy(json) {
  if (!json || typeof json !== "object" || !json.name) return null;
  const t = json.tags && typeof json.tags === "object" && !Array.isArray(json.tags) ? json.tags : {};
  const tags = Object.entries(t).sort((a, b) => b[1] - a[1]).map(([k]) => k);
  if (!tags.length && json.genre) tags.push(...String(json.genre).split(","));
  return { name: String(json.name), tags: uniq(tags) };
}

const decode = (s) => String(s ?? "").replace(/&amp;/g, "&").replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");

/** itch.io game page HTML → { name, tags }. Tags + genre links, in page order. */
export function itchTagsFromHtml(html) {
  const s = String(html ?? "");
  const tags = [];
  for (const m of s.matchAll(/href="https:\/\/itch\.io\/games\/(?:tag|genre)-[a-z0-9-]+"[^>]*>([^<]{1,60})<\/a>/gi)) tags.push(decode(m[1]));
  const title = s.match(/<meta property="og:title" content="([^"]{1,200})"/i)?.[1] ?? s.match(/<title>([^<]{1,200})<\/title>/i)?.[1]?.split(" by ")[0] ?? "";
  return { name: decode(title).trim(), tags: uniq(tags) };
}

async function getJson(fetchImpl, url) {
  const res = await fetchImpl(url, { headers: { "user-agent": UA, accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function steamTags(appid, { fetchImpl = fetch } = {}) {
  const input = { ids: [{ appid }], context: { language: "english", country_code: "US" }, data_request: { include_tag_count: MAX_TAGS, include_basic_info: false } };
  try {
    const [items, list] = await Promise.all([
      getJson(fetchImpl, `${STEAM_API}/IStoreBrowseService/GetItems/v1/?input_json=${encodeURIComponent(JSON.stringify(input))}`),
      getJson(fetchImpl, `${STEAM_API}/IStoreService/GetTagList/v1/?language=english`),
    ]);
    const r = steamTagsFromApi(items, list);
    if (r && r.tags.length) return { ...r, source: "steam" };
  } catch { /* fall back */ }
  try {
    const r = steamTagsFromSpy(await getJson(fetchImpl, `https://steamspy.com/api.php?request=appdetails&appid=${appid}`));
    if (r && r.tags.length) return { ...r, source: "steamspy" };
  } catch { /* none */ }
  return null;
}

export async function itchTags(gameUrl, { fetchImpl = fetch } = {}) {
  try {
    const res = await fetchImpl(gameUrl, { headers: { "user-agent": UA, accept: "text/html" } });
    if (!res.ok) return null;
    const r = itchTagsFromHtml((await res.text()).slice(0, 600_000));
    return r.tags.length ? { ...r, source: "itch" } : null;
  } catch {
    return null;
  }
}

/** Any supported store link → { name, tags, source, url } or { error }. */
export async function tagsFor(url, opts = {}) {
  const appid = steamAppId(url);
  if (appid) {
    const r = await steamTags(appid, opts);
    return r ? { ...r, url: `https://store.steampowered.com/app/${appid}/` } : { error: "Steam didn't return tags for that game." };
  }
  const itch = itchGameUrl(url);
  if (itch) {
    const r = await itchTags(itch, opts);
    return r ? { ...r, url: itch } : { error: "Couldn't read tags from that itch.io page." };
  }
  return { error: "Send a Steam store link (store.steampowered.com/app/…) or an itch.io game link (name.itch.io/game)." };
}

/** Jaccard similarity of two tag lists. */
export function overlap(a, b) {
  const A = new Set(a.map(normTag)), B = new Set(b.map(normTag));
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const x of A) if (B.has(x)) n++;
  return n / (A.size + B.size - n);
}
