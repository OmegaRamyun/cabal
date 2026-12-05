// Chat notifications (Dec 5): announce new ring posts in the ring's Discord
// channel and/or Telegram group, through the cabal-api Worker (api/src/bridge.js).
// The chat secrets stay on the Worker. This module only signs requests:
//  - the ring's creator connects the ring (proof signed with the ring key) and
//    keeps the member list and removed handles up to date (their member key);
//  - every member's Cabal announces their own new posts (their member key).
// Hidden unless CABAL_API is set. No polling: requests happen on human taps
// (connect, add a post) and when the creator opens the ring page.

import { CABAL_API, isOn as apiOn } from "./api.mjs";
import { signEvent, campaignPubkey, hasCampaignKey } from "./nostr.mjs";
import { ensureMemberKeypair, memberPubkeys } from "./membership.mjs";

export const KIND = 27393;
export const SYNC_KEY = "cabal.v2.bridgeSync";
const base = () => CABAL_API.replace(/\/+$/, "");
const hkey = (h) => String(h ?? "").trim().replace(/^@/, "").toLowerCase();

export const isAvailable = () => apiOn();

async function request(sk, action, content) {
  return signEvent({ kind: KIND, tags: [["cabal-bridge", action]], content: JSON.stringify(content) }, sk);
}

async function call(path, body, { fetchImpl = globalThis.fetch } = {}) {
  let res;
  try {
    res = await fetchImpl(`${base()}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new Error("Cabal cannot connect to the notification service. Check your connection.");
  }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `The notification service said HTTP ${res.status}.`);
  return j;
}

export async function status(campaign, { fetchImpl = globalThis.fetch } = {}) {
  const ring = campaignPubkey(campaign);
  if (!ring || !apiOn()) return null;
  try {
    const res = await fetchImpl(`${base()}/bridge/status?ring=${ring}`);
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

/** Connect or change the ring's chats. Only the ring's creator. `discord`: url | null | undefined (keep). */
export async function setup(campaign, { discord, telegram, storage = globalThis.localStorage, fetchImpl } = {}) {
  if (!hasCampaignKey(campaign)) throw new Error("Only someone who can post in this ring can connect it.");
  const admin = ensureMemberKeypair(storage, campaign.id);
  const ring = campaignPubkey(campaign);
  const m = membershipFor(campaign, admin.pubkey);
  const content = { ring, title: campaign.title || campaign.game?.name || "", ...m };
  if (discord !== undefined) content.discord = discord;
  if (telegram === null) content.telegram = null;
  const event = await request(admin.secret, "setup", content);
  const proof = await request(campaign.key, "claim", { admin: admin.pubkey });
  const res = await call("/bridge/setup", { event, proof }, { fetchImpl });
  saveStamp(storage, campaign.id, membershipStamp(m));
  return res;
}

export async function telegramCode(campaign, { storage = globalThis.localStorage, fetchImpl } = {}) {
  const admin = ensureMemberKeypair(storage, campaign.id);
  const event = await request(admin.secret, "telegram-code", { ring: campaignPubkey(campaign) });
  return call("/bridge/telegram-code", { event }, { fetchImpl });
}

/** Announce a post the person just added. Never throws: a failed notice must not break posting. */
export async function notify(campaign, post, { storage = globalThis.localStorage, fetchImpl } = {}) {
  try {
    if (!apiOn() || !hasCampaignKey(campaign) || !post?.id) return { sent: [] };
    const me = ensureMemberKeypair(storage, campaign.id);
    const event = await request(me.secret, "notify", {
      ring: campaignPubkey(campaign), postId: post.id, author: post.author || "",
      text: post.text || "", url: post.url || "", game: campaign.game?.name || "",
    });
    return await call("/bridge/notify", { event }, { fetchImpl });
  } catch {
    return { sent: [] };
  }
}

// ---- membership freshness (creator's browser) ----
function loadStamps(storage) { try { return JSON.parse(storage?.getItem(SYNC_KEY) ?? "{}") || {}; } catch { return {}; } }
function saveStamp(storage, id, stamp) {
  const all = loadStamps(storage); all[id] = stamp;
  try { storage?.setItem(SYNC_KEY, JSON.stringify(all)); } catch { /* blocked */ }
}
/** Creator only: push the member list / removed handles when they changed since the last push. */
export async function syncMembersIfChanged(campaign, { storage = globalThis.localStorage, fetchImpl } = {}) {
  if (!apiOn() || !hasCampaignKey(campaign)) return false;
  const stamps = loadStamps(storage);
  if (!(campaign.id in stamps)) return false; // never connected from this browser
  const admin = ensureMemberKeypair(storage, campaign.id);
  const m = membershipFor(campaign, admin.pubkey);
  if (stamps[campaign.id] === membershipStamp(m)) return false;
  try { await setup(campaign, { storage, fetchImpl }); return true; } catch { return false; }
}

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Ring page → "Chat notifications". Creator: connect Discord / Telegram. Others: a status line. */
export async function mountRingSection(rootEl, { campaign, isCreator, storage = globalThis.localStorage, toast = () => {} } = {}) {
  if (!apiOn() || !rootEl) return;
  const st = await status(campaign);
  const render = (s, note = "") => {
    const on = s?.connected && (s.discord || s.telegram);
    const where = [s?.discord ? "Discord" : "", s?.telegram ? `Telegram (${s.telegram.chat})` : ""].filter(Boolean).join(" and ");
    if (!isCreator) {
      rootEl.hidden = !on;
      rootEl.innerHTML = on ? `<p class="muted">New posts in this ring are announced in ${esc(where)}.</p>` : "";
      return;
    }
    rootEl.hidden = false;
    rootEl.innerHTML = `
      <h3 class="section-eyebrow">Chat notifications</h3>
      <p class="explainer">When anyone in this ring adds a post, Cabal announces it in your group chat, so everyone gets a ping on their phone.</p>
      <p class="muted" data-bridge-status>${on ? `On: ${esc(where)}.` : "Off."}</p>
      <form class="cabal-form bridge-discord" data-bridge-discord>
        <label>Discord channel webhook
          <input type="password" name="hook" autocomplete="off" spellcheck="false" placeholder="${s?.discord ? "Saved. Paste a new link to replace it." : "https://discord.com/api/webhooks/…"}">
        </label>
        <div class="webring-actions">
          <button type="submit" class="btn-sm">${s?.discord ? "Replace" : "Connect Discord"}</button>
          ${s?.discord ? '<button type="button" class="btn-sm" data-bridge-discord-off>Disconnect Discord</button>' : ""}
        </div>
      </form>
      <div class="bridge-telegram">
        ${s?.telegram ? `<p class="muted">Telegram: ${esc(s.telegram.chat)}.</p><button type="button" class="btn-sm" data-bridge-telegram-off>Disconnect Telegram</button>`
          : s?.telegramBot ? '<button type="button" class="btn-sm" data-bridge-telegram>Connect Telegram</button><p class="muted" data-bridge-telegram-steps hidden></p>'
          : '<p class="muted">Telegram is not set up on this server yet.</p>'}
      </div>
      ${note ? `<p class="muted" aria-live="polite">${esc(note)}</p>` : ""}`;
    const busy = (btn, fn) => async (...a) => {
      btn.disabled = true; btn.classList.add("is-working");
      try { await fn(...a); } catch (e) { toast(e.message); } finally { btn.disabled = false; btn.classList.remove("is-working"); }
    };
    const form = rootEl.querySelector("[data-bridge-discord]");
    form?.addEventListener("submit", (e) => {
      e.preventDefault();
      const hook = form.querySelector("input[name=hook]").value.trim();
      if (!hook) { toast("Paste the Discord channel webhook link first."); return; }
      busy(form.querySelector("button[type=submit]"), async () => { render(await setup(campaign, { discord: hook, storage }), "Discord connected."); })();
    });
    const doff = rootEl.querySelector("[data-bridge-discord-off]");
    doff?.addEventListener("click", busy(doff, async () => { render(await setup(campaign, { discord: null, storage }), "Discord disconnected."); }));
    const toff = rootEl.querySelector("[data-bridge-telegram-off]");
    toff?.addEventListener("click", busy(toff, async () => { render(await setup(campaign, { telegram: null, storage }), "Telegram disconnected."); }));
    const tg = rootEl.querySelector("[data-bridge-telegram]");
    tg?.addEventListener("click", busy(tg, async () => {
      if (!s?.connected) await setup(campaign, { storage });
      const { code, bot } = await telegramCode(campaign, { storage });
      const steps = rootEl.querySelector("[data-bridge-telegram-steps]");
      steps.hidden = false;
      steps.innerHTML = `1. In Telegram, add <strong>@${esc(bot)}</strong> to your group.<br>2. In the group, send: <code>/link ${esc(code)}</code><br>The code works for 15 minutes. Then reload this page.`;
    }));
  };
  render(st);
  if (isCreator && st?.connected) void syncMembersIfChanged(campaign, { storage });
}
