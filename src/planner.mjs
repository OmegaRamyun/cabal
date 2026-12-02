// V80n — Planner: a ring's post calendar, plus reminders.
//
// A ring carries `plan`: a list of slots { id, at (ISO), platform, note }.
// The plan syncs with the ring doc, so every member sees the same calendar.
// Who has posted a slot is personal, kept in this browser
// (cabal.v2.planDone), because members finish slots at different times and
// a shared list would race. Reminders fire while Cabal is open; "Write it"
// opens the composer, so posting stays a human tap in the platform's own
// composer (AGENTS.md). Pure helpers; DOM-free.

import { PLATFORMS } from "./intents.mjs";

export const DONE_KEY = "cabal.v2.planDone";
export const MAX_SLOTS = 50;
export const NOTE_MAX = 140;
export const SOON_MS = 24 * 3600 * 1000;
export const PLAN_PLATFORMS = Object.freeze([...PLATFORMS, "other"]);
const HOUR = 3600 * 1000;

const isIso = (v) => typeof v === "string" && !Number.isNaN(Date.parse(v));
const cleanNote = (v) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, NOTE_MAX);

export function newSlotId(rand = Math.random) {
  return "pln_" + Array.from({ length: 10 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(rand() * 36)]).join("");
}

/** Validate a plan from a ring doc or storage: known fields, sane values, sorted, capped. */
export function cleanPlan(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const s of raw) {
    if (!s || typeof s !== "object" || !/^pln_[a-z0-9]{6,16}$/.test(s.id ?? "") || seen.has(s.id) || !isIso(s.at)) continue;
    seen.add(s.id);
    out.push({
      id: s.id,
      at: new Date(s.at).toISOString(),
      platform: PLAN_PLATFORMS.includes(s.platform) ? s.platform : "other",
      note: cleanNote(s.note),
    });
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : 1)).slice(0, MAX_SLOTS);
}

/** New ring with a slot added. Returns { ring, error }. */
export function addSlot(ring, { at, platform, note }, { now = Date.now(), id = newSlotId() } = {}) {
  if (!isIso(at)) return { ring, error: "Pick a date and time." };
  if (Date.parse(at) < now - HOUR) return { ring, error: "That time has already passed." };
  const plan = cleanPlan(ring?.plan);
  if (plan.length >= MAX_SLOTS) return { ring, error: `A ring holds at most ${MAX_SLOTS} planned posts.` };
  const next = { ...structuredClone(ring), plan: cleanPlan([...plan, { id, at, platform, note }]) };
  return { ring: next, error: null };
}

export function removeSlot(ring, slotId) {
  return { ...structuredClone(ring), plan: cleanPlan(ring?.plan).filter((s) => s.id !== slotId) };
}

/** Suggested Kickstarter slots from the ring window (launch, +24h, mid, final 48h, final 3h). */
export function kickstarterSlots(window, { now = Date.now(), platform = "x" } = {}) {
  const s = Date.parse(window?.start ?? ""), e = Date.parse(window?.end ?? "");
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return [];
  const picks = [
    [s - 24 * HOUR, "Tomorrow: launch reminder, ask people to follow the project"],
    [s, "Launch: we're live"],
    [s + 24 * HOUR, "Day two: first-day thanks + what's new"],
    [s + (e - s) / 2, "Mid-campaign: an update, stretch goal or new art"],
    [e - 48 * HOUR, "Final 48 hours: last call"],
    [e - 3 * HOUR, "Final hours: one more post"],
  ];
  return picks.filter(([t]) => t > now).map(([t, note]) => ({ at: new Date(t).toISOString(), platform, note }));
}

/** Add suggested slots, skipping any within an hour of an existing slot. */
export function addSuggested(ring, suggestions, { now = Date.now(), rand = Math.random } = {}) {
  let r = ring;
  let added = 0;
  for (const sug of suggestions) {
    const clash = cleanPlan(r.plan).some((x) => Math.abs(Date.parse(x.at) - Date.parse(sug.at)) < HOUR);
    if (clash) continue;
    const res = addSlot(r, sug, { now, id: newSlotId(rand) });
    if (!res.error) { r = res.ring; added++; }
  }
  return { ring: r, added };
}

// ---- personal "I posted it" (per browser) ----
export function loadDone(storage) {
  try {
    const v = JSON.parse(storage?.getItem(DONE_KEY) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}
export function setDone(storage, ringId, slotId, done = true) {
  const s = loadDone(storage);
  const k = `${ringId}:${slotId}`;
  if (done) s.add(k); else s.delete(k);
  try { storage?.setItem(DONE_KEY, JSON.stringify([...s].slice(-2000))); } catch { /* blocked storage */ }
  return s;
}

/**
 * Upcoming and overdue slots across rings for this person, soonest first.
 * Overdue = up to 24h late and not done. Each: { ring, slot, due, overdue, done }.
 */
export function agenda(rings, done = new Set(), now = Date.now(), { horizonMs = 7 * 24 * HOUR } = {}) {
  const out = [];
  for (const ring of Array.isArray(rings) ? rings : []) {
    for (const slot of cleanPlan(ring?.plan)) {
      const t = Date.parse(slot.at);
      const isDone = done.has(`${ring.id}:${slot.id}`);
      if (t < now - 24 * HOUR || t > now + horizonMs) continue;
      out.push({ ring, slot, due: t, overdue: t <= now && !isDone, done: isDone });
    }
  }
  return out.sort((a, b) => a.due - b.due);
}

/** Slots that should fire a reminder between `from` and `to` (exclusive start), not done. */
export function remindersBetween(rings, done, from, to) {
  return agenda(rings, done, from, { horizonMs: to - from }).filter((x) => !x.done && x.due > from && x.due <= to);
}

export function whenLabel(t, now = Date.now()) {
  const d = t - now;
  const abs = Math.abs(d);
  const m = Math.round(abs / 60000);
  const rel = m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
  if (abs < 60000) return "now";
  return d > 0 ? `in ${rel}` : `${rel} ago`;
}
