// V81 — Per-member keys + membership doc ("Nostr, fixed", ranked option #1).
// Pure, no DOM, dependency-free except ./nostr-schnorr.mjs.
//
// The campaign key becomes the GROUP / admission key, not the signing key:
// each member generates their own keypair in-browser on first open from the
// invite link and stores it in localStorage under `cabal.v2.memberKeys`
// (same risk profile as the campaign key already stored there — anyone with
// the link is a member; anyone without it should not be able to write).
// The campaign event content carries `memberPubkeys: [...]` — the membership
// doc, signed by the campaign key. Clients verify writes against it
// (see applyRelayEvents in src/nostr.mjs). No accounts.
//
// JOIN ORDERING (coordinator wires this into app.js; documented here, not
// implemented here — this module has no DOM and no relay client):
//   1. generate member keypair (ensureMemberKeypair)
//   2. add pubkey to the doc (withMemberPubkey)
//   3. republish the campaign event, campaign-key signed
//   4. then post.
// A member's FIRST post before their pubkey is in the membership doc would
// be rejected by every client, so steps 1–3 must complete before step 4.
//
// REVOCATION: removing a member = removeMemberPubkey + campaign-doc
// republish; clients reject that pubkey's FUTURE writes. Past writes stay
// (documented, not masked — a removed member already has the data).
//
// VOLUME: cache the membership doc and keys locally; fetch once. This
// module adds ZERO new network calls.

import { generateSecretKey, getPublicKey, isValidSecretKey } from "./nostr-schnorr.mjs";

/** localStorage key: JSON map campaignId -> member secret hex. */
export const MEMBER_KEYS_STORAGE_KEY = "cabal.v2.memberKeys";

/** Max member pubkeys carried on one campaign doc (cap in memberPubkeys). */
export const MAX_MEMBER_PUBKEYS = 50;

const PUBKEY_RE = /^[0-9a-f]{64}$/;
const isPubkey = (v) => typeof v === "string" && PUBKEY_RE.test(v);

// Storage seam (same shape as nostr.mjs's storageOf): an explicit storage
// wins, else globalThis.localStorage, else a throwaway in-memory Map so
// pure callers and node tests never touch the DOM.
function storageOf(storage) {
  if (storage) return storage;
  try { if (globalThis.localStorage?.getItem) return globalThis.localStorage; } catch { /* none */ }
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}
const readMap = (st) => {
  try {
    const raw = st.getItem(MEMBER_KEYS_STORAGE_KEY);
    const v = raw == null ? {} : JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch { return {}; }
};
const writeMap = (st, map) => { try { st.setItem(MEMBER_KEYS_STORAGE_KEY, JSON.stringify(map)); return true; } catch { return false; } };

/**
 * ensureMemberKeypair(storage, campaignId) -> { secret, pubkey }.
 * Generates via generateSecretKey() on first call, persists under
 * `cabal.v2.memberKeys`, returns the stored one after. A corrupt stored
 * value is replaced with a fresh keypair (never throws on bad storage).
 */
export function ensureMemberKeypair(storage, campaignId) {
  if (typeof campaignId !== "string" || !campaignId) throw new Error("ensureMemberKeypair needs a campaign id");
  const st = storageOf(storage);
  const map = readMap(st);
  const stored = map[campaignId];
  if (typeof stored === "string" && isValidSecretKey(stored)) {
    return { secret: stored, pubkey: getPublicKey(stored) };
  }
  const secret = generateSecretKey();
  map[campaignId] = secret;
  writeMap(st, map);
  return { secret, pubkey: getPublicKey(secret) };
}

/**
 * loadMemberKeypair(storage, campaignId) -> { secret, pubkey } | null.
 * Null when no keypair was ever generated for this campaign (or the
 * stored value is corrupt — use ensureMemberKeypair to regenerate).
 */
export function loadMemberKeypair(storage, campaignId) {
  if (typeof campaignId !== "string" || !campaignId) return null;
  const stored = readMap(storageOf(storage))[campaignId];
  if (typeof stored !== "string" || !isValidSecretKey(stored)) return null;
  return { secret: stored, pubkey: getPublicKey(stored) };
}

/**
 * memberPubkeys(campaign) -> validated, deduped 64-hex pubkey array from
 * `campaign.memberPubkeys` (empty when absent). Capped at MAX_MEMBER_PUBKEYS
 * (first 50 in doc order). This is the single validator both this module
 * and nostr.mjs's applyRelayEvents use, so the membership list means the
 * same thing everywhere it is read.
 */
export function memberPubkeys(campaign) {
  if (!campaign || !Array.isArray(campaign.memberPubkeys)) return [];
  const seen = new Set();
  const out = [];
  for (const v of campaign.memberPubkeys) {
    if (!isPubkey(v) || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
    if (out.length >= MAX_MEMBER_PUBKEYS) break;
  }
  return out;
}

/**
 * withMemberPubkey(campaign, pubkey) — pure, returns a clone with the
 * pubkey added to `memberPubkeys`. Invalid pubkeys and adds past the
 * 50-member cap return an unchanged clone (never throws); duplicates are
 * a no-op. The caller republishes the campaign event after this.
 */
export function withMemberPubkey(campaign, pubkey) {
  const c = structuredClone(campaign ?? {});
  if (!isPubkey(pubkey)) return c;
  const list = memberPubkeys(c);
  if (list.includes(pubkey)) return c;
  if (list.length >= MAX_MEMBER_PUBKEYS) return c;
  c.memberPubkeys = [...list, pubkey];
  return c;
}

/**
 * removeMemberPubkey(campaign, pubkey) — pure, returns a clone with the
 * pubkey removed from `memberPubkeys` (no-op clone when absent). The
 * caller republishes the campaign event after this; clients reject that
 * pubkey's future writes, past writes stay.
 */
export function removeMemberPubkey(campaign, pubkey) {
  const c = structuredClone(campaign ?? {});
  const list = memberPubkeys(c);
  if (!isPubkey(pubkey) || !list.includes(pubkey)) return c;
  c.memberPubkeys = list.filter((p) => p !== pubkey);
  return c;
}

/** isMemberPubkey(campaign, pubkey) -> boolean. False for any malformed input. */
export function isMemberPubkey(campaign, pubkey) {
  if (!isPubkey(pubkey)) return false;
  return memberPubkeys(campaign).includes(pubkey);
}

/**
 * V81 (coordinator): ensure this browser's member keypair is IN the
 * membership doc. Returns { campaign, memberKeypair, added } — `campaign`
 * is the input unchanged when the pubkey is already listed, else a clone
 * with it added (via withMemberPubkey); `added` tells the caller whether
 * the doc changed (persist it / republish the campaign event when true).
 * The keypair itself is generated (and persisted under cabal.v2.memberKeys)
 * by ensureMemberKeypair on first call. Pure except for the key storage.
 */
export function ensureMemberInDoc(campaign, storage) {
  const memberKeypair = ensureMemberKeypair(storage, campaign?.id);
  if (isMemberPubkey(campaign, memberKeypair.pubkey)) return { campaign, memberKeypair, added: false };
  return { campaign: withMemberPubkey(campaign, memberKeypair.pubkey), memberKeypair, added: true };
}
