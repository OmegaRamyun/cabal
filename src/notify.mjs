// V80u — Notifications: a new post in your ring, or someone shared your post.
//
// While Cabal is open in a tab (visible or not), a watcher fetches ring
// updates from the relays every couple of minutes and on returning to the
// tab, then tells you what's new: an in-app toast, plus a system
// notification when you allowed them. Nothing runs when Cabal is closed
// (no server, no push). "Seen" is per browser (cabal.v2.notifySeen); a ring
// seen for the first time is primed silently, so joining a ring doesn't
// flood you with its history. Pure helpers first; loop in startWatcher.

export const SETTINGS_KEY = "cabal.v2.notify";
export const SEEN_KEY = "cabal.v2.notifySeen";
export const INTERVAL_MS = 5 * 60 * 1000;
const MAX_SEEN = 5000;

const hkey = (h) => String(h ?? "").trim().replace(/^@/, "").toLowerCase();

export function loadSettings(storage) {
  try {
    const v = JSON.parse(storage?.getItem(SETTINGS_KEY) ?? "null");
    return { on: v?.on !== false };
  } catch {
    return { on: true };
  }
}
export function saveSettings(storage, { on }) {
  try { storage?.setItem(SETTINGS_KEY, JSON.stringify({ on: !!on })); } catch { /* blocked */ }
}

export function loadSeen(storage) {
  try {
    const v = JSON.parse(storage?.getItem(SEEN_KEY) ?? "null");
    return { primed: new Set(Array.isArray(v?.primed) ? v.primed : []), seen: new Set(Array.isArray(v?.seen) ? v.seen : []) };
  } catch {
    return { primed: new Set(), seen: new Set() };
  }
}
export function saveSeen(storage, { primed, seen }) {
  try { storage?.setItem(SEEN_KEY, JSON.stringify({ primed: [...primed].slice(-500), seen: [...seen].slice(-MAX_SEEN) })); } catch { /* blocked */ }
}

/** Everything notifiable in a ring: posts by others, and shares of my posts. */
export function itemsIn(ring, me) {
  const mine = hkey(me?.handle);
  const out = [];
  for (const p of Array.isArray(ring?.posts) ? ring.posts : []) {
    if (!p?.id) continue;
    const byMe = mine && hkey(p.author) === mine;
    out.push({ key: `${ring.id}:p:${p.id}`, kind: "post", ring, post: p, silent: byMe });
    for (const a of Array.isArray(p.assists) ? p.assists : []) {
      if (!a?.handle) continue;
      out.push({ key: `${ring.id}:a:${p.id}:${hkey(a.handle)}`, kind: "share", ring, post: p, assist: a, silent: !byMe || hkey(a.handle) === mine });
    }
  }
  return out;
}

/**
 * Pure: what's new since last time. Marks everything seen (mutates `state`).
 * Rings never seen before are primed silently. `quietRingId` (the ring on
 * screen) is marked seen without notifying.
 */
export function collectNew(rings, me, state, { quietRingId = null } = {}) {
  const fresh = [];
  for (const ring of Array.isArray(rings) ? rings : []) {
    if (!ring?.id || ring.demo) continue;
    const firstLook = !state.primed.has(ring.id);
    for (const it of itemsIn(ring, me)) {
      if (state.seen.has(it.key)) continue;
      state.seen.add(it.key);
      if (!firstLook && !it.silent && ring.id !== quietRingId) fresh.push(it);
    }
    state.primed.add(ring.id);
  }
  return fresh;
}

const ringName = (r) => r?.game?.name || r?.title || "your ring";
const who = (x) => x?.authorName || x?.author || x?.name || x?.handle || "Someone";

/** Notification text for a batch: one line each, or a summary for 4+. */
export function messagesFor(items) {
  if (!items.length) return [];
  if (items.length > 3) {
    const rings = new Set(items.map((i) => i.ring.id));
    return [{ title: `${items.length} new updates in ${rings.size === 1 ? ringName(items[0].ring) : `${rings.size} rings`}`, body: "Open Cabal to see them.", ringId: rings.size === 1 ? items[0].ring.id : null, tag: "cabal-batch" }];
  }
  return items.map((i) => i.kind === "post"
    ? { title: `New post in ${ringName(i.ring)}`, body: `${who(i.post)}${i.post.text ? `: ${String(i.post.text).slice(0, 120)}` : " posted."}`, ringId: i.ring.id, tag: `cabal-${i.key}` }
    : { title: `${who(i.assist)} shared your post`, body: `In ${ringName(i.ring)}.`, ringId: i.ring.id, tag: `cabal-${i.key}` });
}

/**
 * Start the watcher. `syncAll()` fetches relay updates and saves them
 * (returns nothing); `getRings()` reads the store after. Returns stop().
 */
export function startWatcher({ getRings, getMe, syncAll, getQuietRingId = () => null, toast, onOpen, storage = globalThis.localStorage, intervalMs = INTERVAL_MS, doc = globalThis.document } = {}) {
  let busy = false;
  // Prime with what's already here, silently, so only later arrivals notify.
  const state0 = loadSeen(storage);
  collectNew(getRings?.() ?? [], getMe?.(), state0);
  saveSeen(storage, state0);

  const tick = async () => {
    if (busy || !loadSettings(storage).on) return;
    busy = true;
    try {
      try { await syncAll?.(); } catch { /* relays unreachable: try next time */ }
      const state = loadSeen(storage); // fresh read: another tab may have shown these
      const visible = doc?.visibilityState !== "hidden";
      const fresh = collectNew(getRings?.() ?? [], getMe?.(), state, { quietRingId: visible ? getQuietRingId() : null });
      saveSeen(storage, state);
      for (const m of messagesFor(fresh)) {
        toast?.(`${m.title}: ${m.body}`);
        try {
          if (!visible && typeof Notification === "function" && Notification.permission === "granted") {
            const n = new Notification(m.title, { body: m.body, tag: m.tag });
            n.onclick = () => { try { globalThis.focus?.(); } catch { /* ignore */ } onOpen?.(m.ringId); n.close?.(); };
          }
        } catch { /* notifications unavailable */ }
      }
    } finally {
      busy = false;
    }
  };
  const id = setInterval(tick, intervalMs);
  const onVis = () => { if (doc?.visibilityState === "visible") tick(); };
  doc?.addEventListener?.("visibilitychange", onVis);
  return { tick, stop: () => { clearInterval(id); doc?.removeEventListener?.("visibilitychange", onVis); } };
}

/** Settings → Notifications. */
export function mountSettings(rootEl, { storage = globalThis.localStorage } = {}) {
  const doc = rootEl.ownerDocument;
  const render = () => {
    rootEl.textContent = "";
    const s = loadSettings(storage);
    const box = doc.createElement("input");
    box.type = "checkbox"; box.checked = s.on; box.name = "notify-on";
    box.addEventListener("change", () => { saveSettings(storage, { on: box.checked }); render(); });
    const label = doc.createElement("label");
    label.append(box, " Tell me when someone posts in my rings or shares my post");
    rootEl.append(label);
    const status = doc.createElement("p");
    status.className = "muted";
    status.setAttribute("aria-live", "polite");
    const perm = typeof Notification === "function" ? Notification.permission : "unsupported";
    if (s.on && perm === "default") {
      const btn = doc.createElement("button");
      btn.type = "button"; btn.className = "btn-sm"; btn.textContent = "Also notify me when Cabal is in another tab";
      btn.addEventListener("click", async () => { try { await Notification.requestPermission(); } catch { /* ignore */ } render(); });
      rootEl.append(btn);
    }
    status.textContent = !s.on ? "Off."
      : perm === "granted" ? "On. You see a message in Cabal. If Cabal is in another tab, you also get a system notification."
      : perm === "denied" ? "On. You see messages in Cabal only. Your browser blocks system notifications for this site."
      : "On. You see messages in Cabal only.";
    const note = doc.createElement("p");
    note.className = "explainer";
    note.textContent = "Cabal checks your rings every 5 minutes while it is open in a tab. When you close Cabal, it stops checking.";
    rootEl.append(status, note);
  };
  render();
}
