// Discord for rings (Dec 5), through the cabal-api Worker (api/src/bridge.js):
//  - Ring ping (creator sets one private channel): "Jo posted about X. If you
//    like it, share it in your own words." For the ring's developers.
//  - #webring feed (each member, their own server): posts marked Showcase
//    appear in every connected #webring channel as the post itself, so each
//    community sees a curated feed of similar and affiliated games.
// Webhook links stay on the Worker. This module signs requests with the
// ring key (first registration) and member keys (everything else).
// Hidden unless CABAL_API is set. Requests happen on human taps (connect,
// add a post) and when the creator opens the ring page (register / member
// list refresh, only when something changed).

import { CABAL_API, isOn as apiOn } from "./api.mjs";
import { signEvent, campaignPubkey, hasCampaignKey } from "./nostr.mjs";
import { ensureMemberKeypair, memberPubkeys } from "./membership.mjs";

export const KIND = 27393;
export const SYNC_KEY = "cabal.v2.bridgeSync";
const base = () => CABAL_API.replace(/\/+$/, "");
const hkey = (h) => String(h ?? "").trim().replace(/^@/, "").toLowerCase();

export const isAvailable = () => apiOn();

const request = (sk, action, content) =>
  signEvent({ kind: KIND, tags: [["cabal-bridge", action]], content: JSON.stringify(content) }, sk);

async function call(path, body, { fetchImpl = globalThis.fetch } = {}) {
  let res;
  try {
    res = await fetchImpl(`${base()}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new Error("Cabal cannot connect to the Discord service. Check your connection.");
  }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `The Discord service said HTTP ${res.status}.`);
  return j;
}

export async function status(campaign, { storage = globalThis.localStorage, fetchImpl = globalThis.fetch } = {}) {
  const ring = campaignPubkey(campaign);
  if (!ring || !apiOn()) return null;
  let me = "";
  try { me = hasCampaignKey(campaign) ? ensureMemberKeypair(storage, campaign.id).pubkey : ""; } catch { me = ""; }
  try {
    const res = await fetchImpl(`${base()}/bridge/status?ring=${ring}${me ? `&me=${me}` : ""}`);
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** The member list the Worker should allow, and the handles removed from the ring. */
export function membershipFor(campaign, adminPub) {
  const members = [...new Set([adminPub, ...memberPubkeys(campaign)].filter(Boolean))];
  const removed = (campaign?.removedMembers ?? []).map((r) => hkey(r?.handle)).filter(Boolean);
  return { members, removed };
}
export const membershipStamp = (m) => JSON.stringify([[...m.members].sort(), [...m.removed].sort()]);

/** Register the ring, or change its settings. Creator only. `ping`: url | null | undefined (keep). */
export async function setup(campaign, { ping, storage = globalThis.localStorage, fetchImpl } = {}) {
  if (!hasCampaignKey(campaign)) throw new Error("Only someone who can post in this ring can set this up.");
  const admin = ensureMemberKeypair(storage, campaign.id);
  const m = membershipFor(campaign, admin.pubkey);
  const content = { ring: campaignPubkey(campaign), title: campaign.title || campaign.game?.name || "", ...m };
  if (ping !== undefined) content.ping = ping;
  const event = await request(admin.secret, "setup", content);
  const proof = await request(campaign.key, "claim", { admin: admin.pubkey });
  const res = await call("/bridge/setup", { event, proof }, { fetchImpl });
  saveStamp(storage, campaign.id, membershipStamp(m));
  return res;
}

/** Connect (webhook) or remove (null) this member's own #webring channel. */
export async function connectFeed(campaign, { webhook, label = "#webring", handle = "", storage = globalThis.localStorage, fetchImpl } = {}) {
  const me = ensureMemberKeypair(storage, campaign.id);
  const event = await request(me.secret, "feed", { ring: campaignPubkey(campaign), handle, webhook, label });
  return call("/bridge/feed", { event }, { fetchImpl });
}

/** The ring was deleted: ask the Worker to forget it (creator only). Quiet on failure. */
export async function forget(campaign, { storage = globalThis.localStorage, fetchImpl } = {}) {
  try {
    if (!apiOn() || !hasCampaignKey(campaign)) return false;
    const admin = ensureMemberKeypair(storage, campaign.id);
    const event = await request(admin.secret, "forget", { ring: campaignPubkey(campaign) });
    return (await call("/bridge/forget", { event }, { fetchImpl })).forgotten === true;
  } catch {
    return false;
  }
}

/** Announce a post the person just added. Never throws: a failed notice must not break posting. */
export async function notify(campaign, post, { showcase = false, storage = globalThis.localStorage, fetchImpl } = {}) {
  try {
    if (!apiOn() || !hasCampaignKey(campaign) || !post?.id) return { sent: [] };
    const me = ensureMemberKeypair(storage, campaign.id);
    const event = await request(me.secret, "notify", {
      ring: campaignPubkey(campaign), postId: post.id, author: post.author || "",
      text: post.text || "", url: post.url || "", game: campaign.game?.name || "", showcase: Boolean(showcase),
    });
    return await call("/bridge/notify", { event }, { fetchImpl });
  } catch {
    return { sent: [] };
  }
}

// ---- creator's browser: register once, then refresh the member list when it changes ----
function loadStamps(storage) { try { return JSON.parse(storage?.getItem(SYNC_KEY) ?? "{}") || {}; } catch { return {}; } }
function saveStamp(storage, id, stamp) {
  const all = loadStamps(storage); all[id] = stamp;
  try { storage?.setItem(SYNC_KEY, JSON.stringify(all)); } catch { /* blocked */ }
}
/** Creator only: register the ring if needed, or push member/removal changes. Quiet on failure. */
export async function syncMembersIfChanged(campaign, { storage = globalThis.localStorage, fetchImpl, force = false } = {}) {
  if (!apiOn() || !hasCampaignKey(campaign)) return false;
  const admin = ensureMemberKeypair(storage, campaign.id);
  const stamp = membershipStamp(membershipFor(campaign, admin.pubkey));
  if (!force && loadStamps(storage)[campaign.id] === stamp) return false;
  try { await setup(campaign, { storage, fetchImpl }); return true; } catch { return false; }
}

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Ring page → "Discord". Everyone: their own #webring channel. Creator: also the ring ping channel. */
export async function mountRingSection(rootEl, { campaign, isCreator, handle = "", storage = globalThis.localStorage, toast = () => {} } = {}) {
  if (!apiOn() || !rootEl) return;
  if (campaign?.demo) {
    rootEl.hidden = false;
    rootEl.innerHTML = '<h3 class="section-eyebrow">Discord</h3><p class="muted">In a real ring, connect your server\'s #webring channel here. Showcase posts then appear in it.</p>';
    return;
  }
  if (isCreator) await syncMembersIfChanged(campaign, { storage });
  let st = await status(campaign, { storage });
  const render = (note = "") => {
    rootEl.hidden = false;
    const ready = Boolean(st?.connected);
    rootEl.innerHTML = `
      <h3 class="section-eyebrow">Discord</h3>
      <div class="bridge-block">
        <h4>Your #webring channel</h4>
        <p class="muted">Show this ring's posts in your own Discord server.</p>
        ${st?.feeds ? `<p class="muted">${st.feeds === 1 ? "1 server in this ring shows" : `${st.feeds} servers in this ring show`} its posts.</p>` : ""}
        ${!ready ? '<p class="muted">Waiting for the ring\'s creator to open this ring once.</p>' : `
        <form class="cabal-form" data-bridge-feed>
          <label>Channel webhook <input type="password" name="hook" autocomplete="off" spellcheck="false" placeholder="${st?.myFeed ? "Connected. Paste a new link to replace it." : "https://discord.com/api/webhooks/…"}"></label>
          <label>Name it (optional) <input type="text" name="label" maxlength="60" placeholder="#webring" value="${esc(st?.myFeed || "")}"></label>
          <div class="webring-actions">
            <button type="submit" class="btn-sm">${st?.myFeed ? "Save" : "Connect my channel"}</button>
            ${st?.myFeed ? '<button type="button" class="btn-sm" data-bridge-feed-off>Disconnect</button>' : ""}
          </div>
        </form>
        <details class="bridge-help"><summary>How to get a webhook link</summary>
          <p>In Discord, open your #webring channel's settings. Go to Integrations, then Webhooks, then New Webhook. Name it Cabal. Tap Copy Webhook URL and paste it here.</p>
        </details>`}
      </div>
      ${isCreator && ready ? `
      <div class="bridge-block">
        <h4>Ring pings</h4>
        <p class="muted">A private channel that pings the ring's developers about each new post.</p>
        <p class="muted">${st?.ping ? "On." : "Off."}</p>
        <form class="cabal-form" data-bridge-ping>
          <label>Channel webhook <input type="password" name="hook" autocomplete="off" spellcheck="false" placeholder="${st?.ping ? "Connected. Paste a new link to replace it." : "https://discord.com/api/webhooks/…"}"></label>
          <div class="webring-actions">
            <button type="submit" class="btn-sm">${st?.ping ? "Replace" : "Connect"}</button>
            ${st?.ping ? '<button type="button" class="btn-sm" data-bridge-ping-off>Disconnect</button>' : ""}
          </div>
        </form>
      </div>` : ""}
      ${note ? `<p class="muted" aria-live="polite">${esc(note)}</p>` : ""}`;
    const busy = (btn, fn) => async () => {
      btn.disabled = true; btn.classList.add("is-working");
      try { await fn(); } catch (e) { toast(e.message); btn.disabled = false; btn.classList.remove("is-working"); }
    };
    const feedForm = rootEl.querySelector("[data-bridge-feed]");
    feedForm?.addEventListener("submit", (e) => {
      e.preventDefault();
      const hook = feedForm.querySelector("input[name=hook]").value.trim();
      const label = feedForm.querySelector("input[name=label]").value.trim() || "#webring";
      if (!hook) { toast(st?.myFeed ? "To change it, paste the channel's webhook link again." : "Paste your channel's webhook link first."); return; }
      busy(feedForm.querySelector("button[type=submit]"), async () => {
        st = { ...st, ...(await connectFeed(campaign, { webhook: hook, label, handle, storage })) };
        render("Your #webring channel is connected.");
      })();
    });
    const feedOff = rootEl.querySelector("[data-bridge-feed-off]");
    feedOff?.addEventListener("click", busy(feedOff, async () => {
      st = { ...st, ...(await connectFeed(campaign, { webhook: null, handle, storage })) };
      render("Your #webring channel is disconnected.");
    }));
    const pingForm = rootEl.querySelector("[data-bridge-ping]");
    pingForm?.addEventListener("submit", (e) => {
      e.preventDefault();
      const hook = pingForm.querySelector("input[name=hook]").value.trim();
      if (!hook) { toast("Paste the ping channel's webhook link first."); return; }
      busy(pingForm.querySelector("button[type=submit]"), async () => { st = { ...st, ...(await setup(campaign, { ping: hook, storage })) }; render("Ring pings are on."); })();
    });
    const pingOff = rootEl.querySelector("[data-bridge-ping-off]");
    pingOff?.addEventListener("click", busy(pingOff, async () => { st = { ...st, ...(await setup(campaign, { ping: null, storage })) }; render("Ring pings are off."); }));
  };
  render();
}
