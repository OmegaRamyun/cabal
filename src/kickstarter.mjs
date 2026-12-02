// V80q/V80l — Kickstarter rings + per-member tracking links.
//
// A ring whose game has a Kickstarter link is a Kickstarter ring: the ring
// page shows the campaign phase and a countdown from the ring's window
// (start = launch, end = campaign end). Every member gets THEIR OWN tracking
// links, so the dev's own dashboards show who drove what, for free:
//   - Kickstarter: the project URL + ?ref=<tag>  (Kickstarter's referrer stats
//     list custom ref tags)
//   - Steam: the store URL + utm_* parameters (Steamworks UTM analytics)
// No calculators, no forecasts (Cade, Dec 1). Pure; no DOM.

const HOUR = 3600 * 1000;

export function isKickstarterUrl(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === "https:" && /(^|\.)kickstarter\.com$/i.test(u.hostname) && /^\/projects\/[^/]+\/[^/]+/.test(u.pathname);
  } catch {
    return false;
  }
}

/** Clean project URL: no query, no hash, no trailing sub-page (/description, /posts…). */
export function projectUrl(url) {
  if (!isKickstarterUrl(url)) return null;
  const u = new URL(String(url));
  const [, , creator, project] = u.pathname.split("/");
  return `https://www.kickstarter.com/projects/${creator}/${project}`;
}

/** Ref/UTM-safe tag from a handle: "@Jo_Dev" -> "jo_dev". */
export function memberTag(handle) {
  const t = String(handle ?? "").trim().replace(/^@/, "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return t || "member";
}

/** Kickstarter link that credits this member in the creator's referrer stats. */
export function kickstarterLinkFor(url, handle) {
  const base = projectUrl(url);
  return base ? `${base}?ref=cabal-${memberTag(handle)}` : null;
}

/** Steam store link with UTM tags: source=cabal, campaign=ring, content=member. */
export function steamLinkFor(url, ring, handle) {
  try {
    const u = new URL(String(url));
    if (u.protocol !== "https:" || !/(^|\.)steampowered\.com$/i.test(u.hostname)) return null;
    u.search = "";
    u.hash = "";
    u.searchParams.set("utm_source", "cabal");
    u.searchParams.set("utm_medium", "ring");
    u.searchParams.set("utm_campaign", memberTag(ring?.title || ring?.id || "ring"));
    u.searchParams.set("utm_content", memberTag(handle));
    return u.toString();
  } catch {
    return null;
  }
}

/** All of a member's tracking links for a ring's game: [{ id, label, url }]. */
export function trackingLinks(ring, handle) {
  const links = ring?.game?.links ?? {};
  const out = [];
  const ks = links.kickstarter ? kickstarterLinkFor(links.kickstarter, handle) : null;
  if (ks) out.push({ id: "kickstarter", label: "Kickstarter", url: ks });
  const st = links.steam ? steamLinkFor(links.steam, ring, handle) : null;
  if (st) out.push({ id: "steam", label: "Steam", url: st });
  return out;
}

export const isKickstarterRing = (ring) => isKickstarterUrl(ring?.game?.links?.kickstarter);

export const PHASES = Object.freeze({
  unset: { label: "Set your launch date", detail: "Add the launch and end dates. Then the ring knows when to post." },
  prelaunch: { label: "Pre-launch", detail: "Ask people to follow the project page. Kickstarter then tells them when it launches." },
  launch: { label: "Launch push", detail: "The first 48 hours are the most important. Everyone posts now." },
  mid: { label: "Mid-campaign", detail: "Share updates, stretch goals and new art. Do not repeat the launch post." },
  final: { label: "Final 48 hours", detail: "Last call. Kickstarter reminds followers, and the ring posts one more time." },
  ended: { label: "Campaign ended", detail: "Thank the ring and share the result." },
});

/** Phase from the ring window { start, end } (ISO), at `now`. */
export function phaseFor(window, now = Date.now()) {
  const s = Date.parse(window?.start ?? ""), e = Date.parse(window?.end ?? "");
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return { id: "unset", ...PHASES.unset };
  const t = typeof now === "number" ? now : now.getTime();
  let id;
  if (t < s) id = "prelaunch";
  else if (t >= e) id = "ended";
  else if (t < s + 48 * HOUR) id = "launch";
  else if (t >= e - 48 * HOUR) id = "final";
  else id = "mid";
  return { id, ...PHASES[id] };
}

/** "3 days 4 hours" style span; minutes under an hour. */
export function span(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"}`;
  const h = Math.floor(m / 60), d = Math.floor(h / 24), rh = h % 24;
  if (d === 0) return `${h} hour${h === 1 ? "" : "s"}`;
  return `${d} day${d === 1 ? "" : "s"}${rh ? ` ${rh} hour${rh === 1 ? "" : "s"}` : ""}`;
}

/** Countdown sentence for the current phase ("" when dates are unset or it ended). */
export function countdown(window, now = Date.now()) {
  const t = typeof now === "number" ? now : now.getTime();
  const s = Date.parse(window?.start ?? ""), e = Date.parse(window?.end ?? "");
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s || t >= e) return "";
  return t < s ? `Launches in ${span(s - t)}` : `Ends in ${span(e - t)}`;
}

/** Validate dates typed in the ring page (datetime-local values). Returns { start, end } ISO or an error. */
export function windowFromInputs(startLocal, endLocal) {
  const s = Date.parse(startLocal ?? ""), e = Date.parse(endLocal ?? "");
  if (!Number.isFinite(s) || !Number.isFinite(e)) return { error: "Add both the launch and end dates." };
  if (e <= s) return { error: "The end date must be after the launch date." };
  if (e - s > 60 * 24 * HOUR) return { error: "A Kickstarter campaign can run for 60 days at most." };
  return { start: new Date(s).toISOString(), end: new Date(e).toISOString() };
}
