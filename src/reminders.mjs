// V80n — Planner reminders and the Home "Coming up" list (DOM side).
// Reminders run only while Cabal is open in a tab: no server, no push.
// A slot fires once per browser (cabal.v2.planFired), as an in-app toast and,
// when the person allowed it, a system notification.

import * as planner from "./planner.mjs";

export const FIRED_KEY = "cabal.v2.planFired";

function loadFired(storage) {
  try { return new Set(JSON.parse(storage?.getItem(FIRED_KEY) ?? "[]")); } catch { return new Set(); }
}
function saveFired(storage, set) {
  try { storage?.setItem(FIRED_KEY, JSON.stringify([...set].slice(-1000))); } catch { /* blocked */ }
}

/**
 * Pure: which slots should fire now. Fires slots that came due since the
 * last check (or within the last 10 minutes on first load) and haven't fired.
 */
export function dueToFire(rings, done, fired, lastCheck, now) {
  const from = Math.min(lastCheck, now - 10 * 60 * 1000);
  return planner.remindersBetween(rings, done, from, now).filter((x) => !fired.has(`${x.ring.id}:${x.slot.id}`));
}

/** Start the reminder loop. Returns stop(). */
export function start({ getRings, storage = globalThis.localStorage, toast, onOpen, intervalMs = 60_000 } = {}) {
  let last = Date.now();
  const tick = () => {
    const now = Date.now();
    const fired = loadFired(storage);
    const due = dueToFire(getRings?.() ?? [], planner.loadDone(storage), fired, last, now);
    last = now;
    for (const { ring, slot } of due) {
      fired.add(`${ring.id}:${slot.id}`);
      const title = `Time to post: ${ring.title || ring.game?.name || "your ring"}`;
      const body = slot.note || "Your ring planned a post for now.";
      toast?.(`${title} — ${body}`);
      try {
        if (typeof Notification === "function" && Notification.permission === "granted") {
          const n = new Notification(title, { body, tag: `cabal-${ring.id}-${slot.id}` });
          n.onclick = () => { try { globalThis.focus?.(); } catch { /* ignore */ } onOpen?.(ring.id); };
        }
      } catch { /* notifications unavailable */ }
    }
    if (due.length) saveFired(storage, fired);
  };
  tick();
  const id = setInterval(tick, intervalMs);
  return () => clearInterval(id);
}

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Home "Coming up": the next planned posts across rings (max 6). */
export function mountAgenda(rootEl, { rings, storage = globalThis.localStorage, now = Date.now() } = {}) {
  const items = planner.agenda(rings, planner.loadDone(storage), now).filter((x) => !x.done).slice(0, 6);
  if (!items.length) return null;
  const doc = rootEl.ownerDocument;
  const section = doc.createElement("section");
  section.className = "home-agenda";
  section.innerHTML = `<h3 class="section-eyebrow">Coming up</h3><ul class="plan-slots">${items.map(({ ring, slot, due, overdue }) => `
      <li class="plan-slot ${overdue ? "plan-due" : "plan-upcoming"}">
        <div class="plan-when"><strong>${esc(ring.title || ring.game?.name || "Ring")}</strong> <span class="muted">${esc(overdue ? `due ${planner.whenLabel(due, now)}` : planner.whenLabel(due, now))}</span></div>
        ${slot.note ? `<div class="plan-note">${esc(slot.note)}</div>` : ""}
        <div class="plan-actions"><a class="btn-sm" href="#/campaign/${encodeURIComponent(ring.id)}">Open ring</a></div>
      </li>`).join("")}</ul>`;
  rootEl.appendChild(section);
  return section;
}
