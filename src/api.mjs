// V80t — the optional cabal-api Worker (api/ in this repo; deployed separately).
// Empty CABAL_API = not deployed: every feature that needs it stays hidden.
// The Worker only reads public Steam/itch store data for a link a person typed.

export const CABAL_API = "https://cabal-api.cadecollinson64.workers.dev";

export const isOn = (base = CABAL_API) => /^https:\/\/[^/]+/.test(base);

/** Store tags for a Steam or itch.io link → { name, tags, source } ; throws a plain-English Error. */
export async function storeTags(url, { base = CABAL_API, fetchImpl = globalThis.fetch } = {}) {
  if (!isOn(base)) throw new Error("Store tag lookup isn't set up.");
  let res;
  try {
    res = await fetchImpl(`${base.replace(/\/+$/, "")}/tags?url=${encodeURIComponent(String(url ?? "").trim())}`);
  } catch {
    throw new Error("Couldn't reach the tag lookup. Check your connection.");
  }
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error) throw new Error(j.error || `Tag lookup failed (HTTP ${res.status}).`);
  return { name: String(j.name ?? ""), tags: Array.isArray(j.tags) ? j.tags.map(String).slice(0, 20) : [], source: String(j.source ?? "") };
}
