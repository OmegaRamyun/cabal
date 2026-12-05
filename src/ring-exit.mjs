// Dec 5 — Leaving and deleting rings.
//
// Leave (any member except the creator): one undo toast (6 s). Then the ring
// records that you left (you drop off the member list for everyone), your own
// #webring channel is disconnected, and this browser forgets the ring.
//
// Delete (creator only): an "Are you sure?" dialog, then a 10 s undo toast.
// Then Cabal asks the relays to erase every earlier version of the ring
// (NIP-09), uploads a small "deleted" marker so every member's Cabal removes
// the ring on its next sync, tells the cabal-api Worker to forget the ring's
// Discord settings, and this browser forgets the ring. Relays that ignore
// deletion requests keep their encrypted copies (see PRIVACY_LINE).
//
// Pure helpers first; the dialog is the only DOM here.

import { MEMBER_KEYS_STORAGE_KEY } from "./membership.mjs";

export const LEAVE_UNDO_MS = 6000;
export const DELETE_UNDO_MS = 10000;

const hkey = (h) => String(h ?? "").trim().replace(/^@/, "").toLowerCase();
const clone = (v) => structuredClone(v);

/** The ring after `handle` leaves: off the member list, recorded as removed by themself, their key dropped. */
export function leaveRingDoc(campaign, handle, myPub, now = new Date().toISOString()) {
  const next = clone(campaign);
  const me = hkey(handle);
  next.members = (next.members ?? []).filter((m) => hkey(m?.handle) !== me);
  if (me) {
    const removed = (next.removedMembers ?? []).filter((r) => hkey(r?.handle) !== me);
    removed.push({ handle: String(handle).trim(), removedAt: now, removedBy: String(handle).trim() });
    next.removedMembers = removed;
  }
  if (myPub && Array.isArray(next.memberPubkeys)) next.memberPubkeys = next.memberPubkeys.filter((k) => k !== myPub);
  return next;
}

/**
 * The marker uploaded when a ring is deleted: keeps only what members' Cabals
 * need to recognise and remove it (id, title for the notice, the key stays
 * local). No game, posts, members or plan.
 */
export function tombstone(campaign, by = "", now = new Date().toISOString()) {
  return {
    id: campaign.id,
    key: campaign.key,
    title: campaign.title || campaign.game?.name || "",
    createdAt: campaign.createdAt,
    createdBy: campaign.createdBy,
    game: { name: "", links: {}, tags: [] },
    members: [],
    posts: [],
    plan: [],
    removedMembers: [],
    deleted: true,
    deletedAt: now,
    deletedBy: String(by ?? "").trim(),
  };
}

/** Rings in `list` marked deleted. */
export const deletedRings = (list) => (Array.isArray(list) ? list : []).filter((c) => c?.deleted === true);

const KEYED_MAPS = [MEMBER_KEYS_STORAGE_KEY, "cabal.v2.rendezvous", "cabal.v2.bridgeSync"];
const PREFIXED_LISTS = ["cabal.v2.planDone", "cabal.v2.planFired"];

/** Forget everything this browser keeps about one ring (keys, relays, reminders, seen notices). */
export function purgeLocal(storage, ringId) {
  if (!storage || !ringId) return;
  const read = (k, fb) => { try { const v = JSON.parse(storage.getItem(k) ?? "null"); return v ?? fb; } catch { return fb; } };
  const write = (k, v) => { try { storage.setItem(k, JSON.stringify(v)); } catch { /* blocked */ } };
  for (const k of KEYED_MAPS) {
    const m = read(k, null);
    if (m && typeof m === "object" && !Array.isArray(m) && ringId in m) { delete m[ringId]; write(k, m); }
  }
  for (const k of PREFIXED_LISTS) {
    const l = read(k, null);
    if (Array.isArray(l)) write(k, l.filter((x) => !String(x).startsWith(`${ringId}:`)));
  }
  const seen = read("cabal.v2.notifySeen", null);
  if (seen && typeof seen === "object") {
    write("cabal.v2.notifySeen", {
      primed: (seen.primed ?? []).filter((x) => x !== ringId),
      seen: (seen.seen ?? []).filter((x) => !String(x).startsWith(`${ringId}:`)),
    });
  }
}

/** Ids of this member's own post events in a ring (for their own deletion request). */
export function myPostEventIds(campaign, handle) {
  const me = hkey(handle);
  return (campaign?.posts ?? []).filter((p) => me && hkey(p.author) === me).map((p) => p.nostr?.eventId).filter(Boolean);
}

/**
 * "Are you sure?" dialog. Resolves true only on the confirm button.
 * Uses <dialog> (Esc and the Cancel button both cancel).
 */
export function confirmDialog(doc, { title, body, confirmLabel = "Delete", cancelLabel = "Cancel" }) {
  return new Promise((resolve) => {
    const d = doc.createElement("dialog");
    d.className = "cabal-dialog";
    d.setAttribute("aria-labelledby", "cabal-dialog-title");
    const h = doc.createElement("h2"); h.id = "cabal-dialog-title"; h.textContent = title;
    const p = doc.createElement("p"); p.textContent = body;
    const row = doc.createElement("div"); row.className = "cabal-dialog-actions";
    const cancel = doc.createElement("button"); cancel.type = "button"; cancel.textContent = cancelLabel;
    const ok = doc.createElement("button"); ok.type = "button"; ok.className = "danger-btn"; ok.textContent = confirmLabel;
    row.append(cancel, ok);
    d.append(h, p, row);
    let answered = false;
    const done = (v) => { if (answered) return; answered = true; try { d.close(); } catch { /* closed */ } d.remove(); resolve(v); };
    cancel.addEventListener("click", () => done(false));
    ok.addEventListener("click", () => done(true));
    d.addEventListener("cancel", (e) => { e.preventDefault(); done(false); });
    d.addEventListener("close", () => done(false));
    doc.body.append(d);
    if (typeof d.showModal === "function") d.showModal(); else d.setAttribute("open", "");
    cancel.focus();
  });
}
