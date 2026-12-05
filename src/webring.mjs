// V80r — Discord webrings: a live ring board + post cards, via webhooks.
//
// A "webring" is a Discord channel webhook (Server Settings → Integrations →
// Webhooks, pointed at #webring). Cabal posts ONE board message there and
// edits it in place on every "Update board", so the channel always shows the
// current rings. Members can also send a post card ("Jo posted about X").
// Everything is a human tap: no timers, no auto-posting (AGENTS.md).
// Webhook URLs are write credentials: they live in this browser only
// (cabal.v2.webrings), never in a ring doc, never synced.
// Pure helpers first; network in publishBoard/sendCard; DOM in mountSettings.

import { isValidWebhookUrl, buildPayload, CAMPAIGN_DISCLOSURE, ANNOUNCEMENT_GUIDE } from "./discord.mjs";
import * as kickstarter from "./kickstarter.mjs";
import { showToast } from "./nav.mjs";

export const STORAGE_KEY = "cabal.v2.webrings";
export const MAX_WEBRINGS = 5;
export const BOARD_MAX_RINGS = 25; // Discord: 25 fields per embed
export const APP_URL = "https://cabal.omegaramyun.workers.dev/";

const clip = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
// Discord markdown: keep link text from breaking out of [..](..).
const mdText = (s, n) => clip(s, n).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S*/gi, "").replace(/[[\]()*_~`|>\\]/g, "").trim();
const isHttps = (u) => { try { return new URL(u).protocol === "https:"; } catch { return false; } };

export function newWebringId(rand = Math.random) {
  return "wr_" + Array.from({ length: 8 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(rand() * 36)]).join("");
}

/** Webhook base without trailing slash or query (for ?wait=true and /messages/<id>). */
export function webhookBase(url) {
  const c = isValidWebhookUrl(url);
  if (!c.valid) return null;
  const u = new URL(c.url);
  return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
}

export function cleanEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const url = webhookBase(raw.url);
  if (!url || !/^wr_[a-z0-9]{6,16}$/.test(raw.id ?? "")) return null;
  return {
    id: raw.id,
    label: clip(raw.label, 40) || "#webring",
    url,
    boardId: typeof raw.boardId === "string" && /^\d{5,25}$/.test(raw.boardId) ? raw.boardId : null,
    ringIds: Array.isArray(raw.ringIds) ? [...new Set(raw.ringIds.filter((x) => typeof x === "string"))].slice(0, 200) : null,
  };
}

export function loadWebrings(storage) {
  try {
    const v = JSON.parse(storage?.getItem(STORAGE_KEY) ?? "[]");
    return (Array.isArray(v) ? v : []).map(cleanEntry).filter(Boolean).slice(0, MAX_WEBRINGS);
  } catch {
    return [];
  }
}
export function saveWebrings(storage, list) {
  const clean = (Array.isArray(list) ? list : []).map(cleanEntry).filter(Boolean).slice(0, MAX_WEBRINGS);
  try { storage?.setItem(STORAGE_KEY, JSON.stringify(clean)); return true; } catch { return false; }
}

/** Add a webring. Returns { list, error }. */
export function addWebring(list, { label, url }, { rand = Math.random } = {}) {
  const check = isValidWebhookUrl(url);
  if (!check.valid) return { list, error: "That is not a Discord webhook link. Copy it from the channel settings: Integrations, then Webhooks." };
  if (list.length >= MAX_WEBRINGS) return { list, error: `You can save up to ${MAX_WEBRINGS} webrings.` };
  const base = webhookBase(url);
  if (list.some((w) => w.url === base)) return { list, error: "You already saved that webhook." };
  const entry = cleanEntry({ id: newWebringId(rand), label, url: base, boardId: null, ringIds: null });
  return { list: [...list, entry], error: null };
}

/** The rings a webring shows: its picked rings, or (null) every real ring. Demo rings never. */
export function ringsFor(entry, rings) {
  const real = (Array.isArray(rings) ? rings : []).filter((r) => r && r.id && !r.demo);
  return entry?.ringIds ? real.filter((r) => entry.ringIds.includes(r.id)) : real;
}

function ringPosts(ring) {
  const posts = Array.isArray(ring?.posts) ? ring.posts.filter((p) => p && isHttps(p.url)) : [];
  if (ring?.anchorPost && isHttps(ring.anchorPost.url) && !posts.some((p) => p.url === ring.anchorPost.url)) posts.push(ring.anchorPost);
  return posts.sort((a, b) => (Date.parse(b.createdAt ?? "") || 0) - (Date.parse(a.createdAt ?? "") || 0));
}

const STORE_LABELS = [["steam", "Steam"], ["itch", "itch.io"], ["kickstarter", "Kickstarter"]];

/** One board field for a ring. */
export function ringField(ring, now = Date.now()) {
  const g = ring?.game ?? {};
  const name = clip(g.name || ring?.title || "Untitled game", 200);
  const members = Array.isArray(ring?.members) ? ring.members.length : 0;
  const posts = ringPosts(ring);
  const lines = [`${members} ${members === 1 ? "dev" : "devs"} · ${posts.length} ${posts.length === 1 ? "post" : "posts"}`];
  if (kickstarter.isKickstarterRing(ring)) {
    const phase = kickstarter.phaseFor(ring.window, now);
    const cd = kickstarter.countdown(ring.window, now);
    lines.push(`Kickstarter: ${phase.label}${cd ? ` · ${cd}` : ""}`);
  }
  if (posts[0]) lines.push(`[Latest post by ${mdText(posts[0].authorName || posts[0].author || "a member", 40) || "a member"}](${posts[0].url})`);
  const stores = STORE_LABELS.filter(([k]) => isHttps(g.links?.[k])).map(([k, label]) => `[${label}](${g.links[k]})`);
  if (stores.length) lines.push(stores.join(" · "));
  return { name, value: lines.join("\n").slice(0, 1024), inline: false };
}

/** The board message: one embed listing the rings, newest activity first. */
export function boardPayload(rings, { now = Date.now(), appUrl = APP_URL } = {}) {
  const list = (Array.isArray(rings) ? rings : []).slice().sort((a, b) => {
    const la = Date.parse(ringPosts(a)[0]?.createdAt ?? a.createdAt ?? "") || 0;
    const lb = Date.parse(ringPosts(b)[0]?.createdAt ?? b.createdAt ?? "") || 0;
    return lb - la;
  });
  const shown = list.slice(0, BOARD_MAX_RINGS);
  const embed = {
    title: "Webring board",
    url: appUrl,
    description: shown.length
      ? "Indie developers who help promote each other's games. If you like a game, share it in your own words. To join a ring, ask in this channel."
      : "No rings on the board yet.",
    fields: shown.map((r) => ringField(r, now)),
    footer: { text: `${CAMPAIGN_DISCLOSURE} Updated by hand from Cabal.` },
    timestamp: new Date(now).toISOString(),
  };
  const more = list.length - shown.length;
  return buildPayload({ content: more > 0 ? `${more} more ring${more === 1 ? "" : "s"} not shown.` : "", embeds: [embed] });
}

/** A post card: "<author> posted about <game>", linking the post. */
export function postCardPayload(ring, post) {
  const g = ring?.game ?? {};
  const who = clip(post?.authorName || post?.author || "A ring member", 80);
  const embed = {
    title: clip(`${who} posted about ${g.name || ring?.title || "their game"}`, 250),
    url: isHttps(post?.url) ? post.url : undefined,
    description: [post?.text ? `“${clip(post.text, 300)}”` : "", "If you like it, share it in your own words."].filter(Boolean).join("\n\n"),
    footer: { text: CAMPAIGN_DISCLOSURE },
  };
  if (post?.createdAt && !Number.isNaN(Date.parse(post.createdAt))) embed.timestamp = new Date(post.createdAt).toISOString();
  return buildPayload({ content: "", embeds: [embed] });
}

function discordError(status) {
  if (status === 401 || status === 403 || status === 404) return "Discord refused this webhook. Someone may have deleted it. Make a new webhook and save it again.";
  if (status === 429) return "Discord says to slow down. Wait one minute, then try again.";
  if (status === 400) return "Discord did not accept the message. It may be too long.";
  return `Discord said HTTP ${status}.`;
}

/**
 * Post the board, or edit it in place when it was posted before.
 * Returns { ok, boardId, edited, error }. The caller saves boardId.
 */
export async function publishBoard(entry, rings, { fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const base = webhookBase(entry?.url);
  if (!base) return { ok: false, boardId: null, edited: false, error: "That webhook link is not valid." };
  const body = JSON.stringify(boardPayload(ringsFor(entry, rings), { now }));
  const headers = { "content-type": "application/json" };
  try {
    if (entry.boardId) {
      const res = await fetchImpl(`${base}/messages/${entry.boardId}`, { method: "PATCH", headers, body });
      if (res.ok) return { ok: true, boardId: entry.boardId, edited: true, error: null };
      // 404 with a live webhook = the board message was deleted: post a new one.
      if (res.status !== 404) return { ok: false, boardId: entry.boardId, edited: false, error: discordError(res.status) };
    }
    const res = await fetchImpl(`${base}?wait=true`, { method: "POST", headers, body });
    if (!res.ok) return { ok: false, boardId: null, edited: false, error: discordError(res.status) };
    const j = await res.json().catch(() => ({}));
    const id = typeof j?.id === "string" && /^\d{5,25}$/.test(j.id) ? j.id : null;
    return { ok: true, boardId: id, edited: false, error: null };
  } catch {
    return { ok: false, boardId: entry.boardId ?? null, edited: false, error: "Cabal cannot connect to Discord. Check your connection." };
  }
}

export async function sendCard(entry, ring, post, { fetchImpl = globalThis.fetch } = {}) {
  const base = webhookBase(entry?.url);
  if (!base) return { ok: false, error: "That webhook link isn't valid." };
  try {
    const res = await fetchImpl(base, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(postCardPayload(ring, post)) });
    return res.ok ? { ok: true, error: null } : { ok: false, error: discordError(res.status) };
  } catch {
    return { ok: false, error: "Couldn't reach Discord. Check your connection." };
  }
}

/** Publish and persist the new boardId. Returns publishBoard's result. */
export async function updateBoard(storage, entryId, rings, opts = {}) {
  const list = loadWebrings(storage);
  const entry = list.find((w) => w.id === entryId);
  if (!entry) return { ok: false, error: "That webring is not saved anymore." };
  const res = await publishBoard(entry, rings, opts);
  if (res.ok && res.boardId !== entry.boardId) saveWebrings(storage, list.map((w) => (w.id === entryId ? { ...w, boardId: res.boardId } : w)));
  return res;
}

export const SETUP_STEPS = Object.freeze([
  "In your Discord server, make a #webring channel, or use a channel you already have.",
  "Open the channel settings. Go to Integrations, then Webhooks, then New Webhook. Name it Cabal. Tap Copy Webhook URL.",
  "Paste the link below and tap Save webring. Then tap Post board. Cabal posts the board once. After that, it changes the same message each time you tap Update board.",
  "Optional: make #webring an Announcement channel. Then other servers can follow it and see the board too.",
]);

/** Settings → Discord webrings. */
export function mountSettings(rootEl, { storage = globalThis.localStorage, getRings = () => [], fetchImpl } = {}) {
  const doc = rootEl.ownerDocument;
  const el = (tag, props = {}, ...kids) => {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const k of kids) if (k != null) n.append(k);
    return n;
  };
  const render = (flash = null) => {
    rootEl.textContent = "";
    const wrap = el("div", { class: "webrings" });
    const guide = el("details", { class: "webring-guide" }, el("summary", { text: "How to set it up" }),
      el("ol", {}, ...SETUP_STEPS.map((s) => el("li", { text: s }))),
      el("p", { class: "muted", text: "Discord limits for Announcement channels: a channel can publish 10 messages per hour. A channel can follow up to 10 Announcement channels. Discord removes @everyone and @here from the copies." }));
    wrap.append(guide);

    const list = loadWebrings(storage);
    const rings = (getRings() ?? []).filter((r) => r && !r.demo);
    for (const w of list) {
      const status = el("p", { class: "muted", "aria-live": "polite", text: flash?.id === w.id ? flash.text : (w.boardId ? "The board is posted. You can update it at any time." : "The board is not posted yet.") });
      const picks = el("fieldset", { class: "webring-rings" }, el("legend", { text: "Rings on this board" }));
      const allBox = el("input", { type: "checkbox" });
      allBox.checked = w.ringIds === null;
      picks.append(el("label", {}, allBox, " All my rings"));
      const boxes = rings.map((r) => {
        const b = el("input", { type: "checkbox", value: r.id });
        b.checked = w.ringIds === null || w.ringIds.includes(r.id);
        b.disabled = w.ringIds === null;
        picks.append(el("label", {}, b, ` ${r.game?.name || r.title || r.id}`));
        return b;
      });
      const persistPicks = () => {
        const ringIds = allBox.checked ? null : boxes.filter((b) => b.checked).map((b) => b.value);
        saveWebrings(storage, loadWebrings(storage).map((x) => (x.id === w.id ? { ...x, ringIds } : x)));
        render({ id: w.id, text: "Saved. Tap Update board to show the change in Discord." });
      };
      allBox.addEventListener("change", persistPicks);
      boxes.forEach((b) => b.addEventListener("change", persistPicks));
      const go = el("button", { type: "button", class: "btn-sm", text: w.boardId ? "Update board" : "Post board" });
      go.addEventListener("click", async () => {
        go.disabled = true;
        go.classList.add("is-working");
        status.textContent = "Sending to Discord…";
        const res = await updateBoard(storage, w.id, getRings() ?? [], { fetchImpl });
        render({ id: w.id, text: res.ok ? (res.edited ? "Board updated in Discord." : "Board posted in Discord.") : res.error });
      });
      const forget = el("button", { type: "button", class: "btn-sm", text: "Forget" });
      forget.addEventListener("click", () => {
        const before = loadWebrings(storage);
        saveWebrings(storage, before.filter((x) => x.id !== w.id));
        render();
        showToast(`Forgot ${w.label}.`, { doc, action: { label: "Undo", onAction: () => { saveWebrings(storage, before); render(); } } });
      });
      wrap.append(el("div", { class: "webring-entry", "data-webring": w.id },
        el("h4", { text: w.label }), picks, el("div", { class: "webring-actions" }, go, " ", forget), status));
    }

    if (list.length < MAX_WEBRINGS) {
      const form = el("form", { class: "cabal-form webring-add" });
      const label = el("input", { type: "text", name: "label", maxlength: "40", placeholder: "e.g. Indie Devs #webring" });
      const url = el("input", { type: "password", name: "url", autocomplete: "off", spellcheck: "false", placeholder: "https://discord.com/api/webhooks/…" });
      const err = el("p", { class: "form-error", "aria-live": "polite" });
      form.append(el("label", {}, "Name ", label), el("label", {}, "Webhook URL ", url), err,
        el("button", { type: "submit", class: "btn-sm", text: "Save webring" }));
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const res = addWebring(loadWebrings(storage), { label: label.value, url: url.value });
        if (res.error) { err.textContent = res.error; return; }
        if (!saveWebrings(storage, res.list)) { err.textContent = "This browser did not save it. It blocks storage for this site."; return; }
        render();
      });
      wrap.append(form);
    }
    wrap.append(el("p", { class: "explainer", text: "Webhook links stay in this browser. Anyone with the link can post in that channel. Do not share it." }));
    rootEl.append(wrap);
  };
  render();
}
