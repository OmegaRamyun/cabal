// V43b — Nostr sync for the sustained ring with shared campaign keypair + removal
// (spec: cabal-bench/redesign-sustained-ring.md §16, §17).
// Pure functions + a vanilla-WebSocket relay client + mount() for the sync panel.
// No npm deps, no backend. DOM only in mount().
//
// KEY / PRIVACY RULES (hard):
//  - The keypair belongs to the CAMPAIGN, never the user. No accounts, no per-user
//    vault, no key onboarding, no nsec shown to the user.
//  - The campaign `key` lives on the campaign object (localStorage) and in the invite
//    link URL fragment ONLY. It is NEVER published in any relay event, NEVER put in a
//    URL query param, NEVER logged, NEVER in data/campaigns.json or campaigns.atom.
//  - Anything on a public relay is public, and Nostr events cannot be reliably deleted.

import {
  getPublicKey, generateSecretKey, isValidSecretKey, sign, verify, sha256,
  bytesToHex, hexToBytes,
} from "./nostr-schnorr.mjs";
import { cleanStats } from "./engagement.mjs";
import { showToast } from "./nav.mjs";
import { cleanPlan } from "./planner.mjs";
import { memberPubkeys, ensureMemberInDoc } from "./membership.mjs";
import { encryptPayload, maybeDecrypt, isEncrypted } from "./envelope.mjs";

// V81 — Dedicated campaign kind 30378 (was 30078, NIP-78 application-specific
// data). NIP-78 (amended 2026-09-03, PR #2458) says 30078 is "not meant to
// be used as a generic interchange format for data that should be public or
// exchanged between different applications" and that apps needing
// interoperability "should use dedicated kinds instead" — and relays SHOULD
// require NIP-42 AUTH before serving 78/30078, and only to the authenticated
// owner. Cabal's campaign doc is exactly that shape: one addressable doc
// per ring (d = cabal:<id>), carrying the campaign JSON + memberPubkeys,
// signed by the campaign (group/admission) key. 30378 is in the addressable
// range 30000–39999 (newest per author+kind+d-tag, naddr-addressable) and
// was verified unassigned 2026-11-26 against the NIP-51/NIP-78 kind lists
// and the public kind registries (addressable list runs 30315 -> 30382 with
// no 30378; an exact "30378" search returns no Nostr use). Fallback if a
// collision is ever found: 31378. Publish ONLY 30378; decode 30078 too.
export const KIND_CAMPAIGN = 30378;
// V81 — legacy kind 30078 campaign doc. DECODE ONLY, never construct: rings
// published before this round wrote their doc as kind 30078, and stranding
// them would lose history. No code path may build a kind 30078 event.
export const KIND_CAMPAIGN_LEGACY = 30078;
// V79 — NIP-78 app-record kind for Cabal posts/assists (was kind 1, the
// social-note kind, which carried JSON blobs off-label). NIP-78 (amended
// 2026-09-03, PR #2458): kind 78 is the normal event "for when the app needs
// to store and query multiple events of the same type. Apps should use some
// unique tag (even a `d` tag) for grouping these events together." The
// campaign doc is now kind 30378 (legacy 30078). Relays SHOULD require
// NIP-42 AUTH before accepting/serving kinds 78 and 30078, and SHOULD only
// serve them to the authenticated owner — the campaign keypair, which every
// ring member holds.
export const KIND_APP_RECORD = 78;
// V79 — legacy kind 1 (social note). DECODE ONLY, never construct: rings
// published before this round wrote posts/assists as kind 1, and stranding
// them would lose history. No code path may build a kind 1 event.
export const KIND_LEGACY_NOTE = 1;
// V79 — NIP-42 AUTH event kind (ephemeral; tags ["relay", url] +
// ["challenge", challenge]).
export const KIND_AUTH = 22242;
export const STORAGE_KEYS = Object.freeze({
  relays: "cabal.v2.relays",
  // V81 — per-campaign rendezvous relays: campaignId -> [relay urls].
  // localStorage-only; the relays themselves are the adopted link relays,
  // so they are already visible + removable in the Relays panel.
  rendezvous: "cabal.v2.rendezvous",
});

// V47: relay.nostr.band was dropped — it timed out twice from a live browser
// (Nov 23 2026) while damus and nos.lol answered. Add it back only after a
// fresh live check. KNOWN_DEAD_RELAYS is what the tests pin the defaults against.
// V76: relay.damus.io DEMOTED — live browser probe Nov 24 2026: damus was
// unreachable in 4/4 relay ops while nos.lol answered every time. (It answered
// Nov 23, so this is a demotion, not a death sentence: re-add only after a
// fresh live check.) No replacement relay is named here: a Nov 24 probe from
// this box failed every endpoint including known-good nos.lol, so the sandbox
// cannot verify a second relay — verify one live before adding it.
// V81: the default is now the Cabal rendezvous relay — Nosflare on
// Cloudflare Workers, live-verified 2026-11-26 (handshake + NIP-42 AUTH
// challenge answered and OK'd + publish/fetch round-trip + unauthenticated
// publish/subscribe rejected). One rendezvous relay per ring, carried by the
// invite link; "Use the suggested relays" lands fresh users on it. nos.lol
// is no longer a default — it is the encrypted backup (BACKUP_RELAYS), fed
// debounced from the explicit Sync action, never per event.
export const DEFAULT_RELAYS = Object.freeze([
  "wss://cabal-relay.omegaramyun.workers.dev",
]);
// Relays that moved. Old invite links, stored relay lists and per-ring
// rendezvous still carry the old host; every relay URL passes through
// renameRelayHost, so they all reach the relay at its new address.
// Dec 2 2026: the account's workers.dev subdomain was renamed.
export const RELAY_HOST_RENAMES = Object.freeze({
  "cabal-relay.cadecollinson64.workers.dev": "cabal-relay.omegaramyun.workers.dev",
});
/** Swap a moved relay's host; anything else comes back unchanged. */
export function renameRelayHost(u) {
  try {
    const url = new URL(String(u).trim());
    const to = RELAY_HOST_RENAMES[url.hostname.toLowerCase()];
    if (!to) return u;
    url.hostname = to;
    return url.href.replace(/\/$/, "");
  } catch { return u; }
}
export const BACKUP_RELAYS = Object.freeze([
  "wss://nos.lol",
]);
export const DEMOTED_RELAYS = Object.freeze(["wss://relay.damus.io"]);
export const KNOWN_DEAD_RELAYS = Object.freeze(["wss://relay.nostr.band"]);

export const PRIVACY_LINE = "The relay keeps your ring in encrypted form. It cannot read your posts. It can see when a ring changes. You cannot fully delete a ring from a relay.";

/** Plain name for a relay: the Cabal Relay and the backup get names, others show their address. */
export function relayLabel(url) {
  const u = normalizeRelayUrl(url) ?? String(url ?? "");
  if (DEFAULT_RELAYS.map(normalizeRelayUrl).includes(u)) return "Cabal Relay (default)";
  if (BACKUP_RELAYS.map(normalizeRelayUrl).includes(u)) return "nos.lol (backup)";
  return u;
}

export const COPY = Object.freeze({
  privacy: PRIVACY_LINE,
});

// ---------------------------------------------------------------------------
// bech32 (BIP-173 checksum, NIP-19 usage: no 90-char limit)
// ---------------------------------------------------------------------------
const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values) {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}
const hrpExpand = (hrp) => [
  ...[...hrp].map((c) => c.charCodeAt(0) >>> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31),
];
function convertBits(data, from, to, pad) {
  let acc = 0, bits = 0;
  const out = [], maxv = (1 << to) - 1;
  for (const v of data) {
    if (v < 0 || v >> from) return null;
    acc = (acc << from) | v; bits += from;
    while (bits >= to) { bits -= to; out.push((acc >> bits) & maxv); }
  }
  if (pad) { if (bits) out.push((acc << (to - bits)) & maxv); }
  else if (bits >= from || ((acc << (to - bits)) & maxv)) return null;
  return out;
}
export function bech32Encode(hrp, bytes) {
  const data = convertBits([...bytes], 8, 5, true);
  const chk = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const check = [0, 1, 2, 3, 4, 5].map((i) => (chk >>> (5 * (5 - i))) & 31);
  return hrp + "1" + [...data, ...check].map((d) => CHARSET[d]).join("");
}
/** -> { hrp, bytes } or null on any malformed/mis-checksummed input. */
export function bech32Decode(str) {
  if (typeof str !== "string") return null;
  const s = str.trim();
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) return null;
  const l = s.toLowerCase();
  const pos = l.lastIndexOf("1");
  if (pos < 1 || pos + 7 > l.length) return null;
  const hrp = l.slice(0, pos);
  const data = [];
  for (const c of l.slice(pos + 1)) {
    const i = CHARSET.indexOf(c);
    if (i < 0) return null;
    data.push(i);
  }
  if (polymod([...hrpExpand(hrp), ...data]) !== 1) return null;
  const bytes = convertBits(data.slice(0, -6), 5, 8, false);
  return bytes ? { hrp, bytes: Uint8Array.from(bytes) } : null;
}

export const npubEncode = (pubHex) => bech32Encode("npub", hexToBytes(pubHex));
export function npubDecode(npub) {
  const d = bech32Decode(npub);
  return d && d.hrp === "npub" && d.bytes.length === 32 ? bytesToHex(d.bytes) : null;
}

/** NIP-19 naddr for a campaign: the short pointer a #c= link can carry. */
export function naddrEncode({ identifier, pubkey, kind = KIND_CAMPAIGN, relays = [] }) {
  const enc = new TextEncoder();
  const tlv = (t, v) => [t, v.length, ...v];
  const k = [(kind >>> 24) & 255, (kind >>> 16) & 255, (kind >>> 8) & 255, kind & 255];
  const bytes = [
    ...tlv(0, enc.encode(identifier)),
    ...relays.flatMap((r) => tlv(1, enc.encode(r))),
    ...tlv(2, hexToBytes(pubkey)),
    ...tlv(3, k),
  ];
  return bech32Encode("naddr", Uint8Array.from(bytes));
}
export function naddrDecode(str) {
  const d = bech32Decode(str);
  if (!d || d.hrp !== "naddr") return null;
  const out = { identifier: null, pubkey: null, kind: null, relays: [] };
  const b = d.bytes, dec = new TextDecoder();
  for (let i = 0; i < b.length;) {
    const t = b[i], len = b[i + 1];
    if (i + 2 + len > b.length) return null;
    const v = b.slice(i + 2, i + 2 + len);
    if (t === 0) out.identifier = dec.decode(v);
    else if (t === 1) out.relays.push(dec.decode(v));
    else if (t === 2 && len === 32) out.pubkey = bytesToHex(v);
    else if (t === 3 && len === 4) out.kind = ((v[0] << 24) | (v[1] << 16) | (v[2] << 8) | v[3]) >>> 0;
    i += 2 + len;
  }
  return out.identifier != null && out.pubkey && out.kind != null ? out : null;
}

// ---------------------------------------------------------------------------
// Campaign keypair (shared per campaign; invisible to users)
// ---------------------------------------------------------------------------
// Seam with V43a: `campaign.key` is an opaque 64-char lowercase hex secp256k1
// secret key stored on the campaign object (persisted in cabal.v2.campaigns).
//  - On create: pass `key: generateCampaignKey().key` to createCampaign().
//  - On join via invite link: the fragment carries the key, stored on campaign.key.
//  - On discovery (public list / naddr without key): campaign.key is absent (read-only).

export function isValidCampaignKey(key) {
  return typeof key === "string" && /^[0-9a-f]{64}$/.test(key) && isValidSecretKey(key);
}

export function hasCampaignKey(campaign) {
  return Boolean(campaign && isValidCampaignKey(campaign.key));
}

/** Generate a fresh campaign keypair: { key, pubkey }. Pure; never touches storage. */
export function generateCampaignKey() {
  const key = generateSecretKey();
  return { key, pubkey: getPublicKey(key) };
}

/**
 * Derive { key, pubkey } from campaign.key when valid, or generate a fresh
 * keypair when missing. Pure: never mutates `campaign`.
 */
export function campaignKeypair(campaign) {
  if (hasCampaignKey(campaign)) {
    return { key: campaign.key, pubkey: getPublicKey(campaign.key) };
  }
  return generateCampaignKey();
}

/** Authoritative pubkey for a campaign: derived from campaign.key, else campaign.nostr.pubkey. */
export function campaignPubkey(campaign) {
  if (hasCampaignKey(campaign)) return getPublicKey(campaign.key);
  return typeof campaign?.nostr?.pubkey === "string" && /^[0-9a-f]{64}$/.test(campaign.nostr.pubkey)
    ? campaign.nostr.pubkey
    : null;
}

// ---------------------------------------------------------------------------
// V76 — publish truth: stamping local nostr.createdAt at publish time
// ---------------------------------------------------------------------------
/**
 * Stamp a campaign with the relay-accepted publish of its kind-30378 event.
 * Pure: returns a clone, never mutates `campaign`. The stamp is the single
 * source of "published" truth the UI reads: the membership line
 * ("last synced …" vs "not published yet") and the share-link upgrade
 * (campaign-page shareLinkFor keys on `nostr.createdAt` + campaign key).
 * Only call with an event a relay actually accepted — stamping an
 * unaccepted event would upgrade the share link to an naddr the relays
 * have never seen. Preserves `key` and any existing `nostr` fields.
 */
export function stampPublished(campaign, event) {
  if (!campaign || typeof campaign !== "object") return campaign;
  const c = structuredClone(campaign);
  if (!event || !Number.isInteger(event.created_at)) return c;
  c.nostr = { ...(c.nostr ?? {}), pubkey: event.pubkey, eventId: event.id, createdAt: event.created_at };
  return c;
}

/** True when the ring has a relay-accepted publish stamped locally. */
export const isPublished = (campaign) =>
  Number.isInteger(campaign?.nostr?.createdAt) && campaign.nostr.createdAt > 0;

/**
 * The exact condition the share link upgrades on: published AND writable
 * (campaign-page shareLinkFor: `nostr.createdAt && hasCampaignKey`).
 * A read-only ring (no key) never gets the short naddr link, even if a
 * fetch stamped createdAt — only the key holder can share the join link.
 */
export const shortLinkReady = (campaign) => isPublished(campaign) && hasCampaignKey(campaign);

/**
 * Nudge for a writable ring that has never been published — the discoverability
 * hook for the Sync panel (mount renders it) and for app.js after ring
 * creation. Pure. Returns null when there is nothing to nudge about
 * (read-only ring, or already published).
 * `relayInfo` is `{ configured, relays }` as returned by loadRelays().
 */
export function syncNudgeFor(campaign, relayInfo = {}) {
  if (!campaign || !hasCampaignKey(campaign) || isPublished(campaign)) return null;
  const { configured = false, relays = [] } = relayInfo;
  if (!configured || !relays.length) {
    return {
      kind: "setup",
      text: "This ring is not on the relay yet. Cabal uploads it when you open the ring. If this message stays, tap Upload my ring.",
    };
  }
  return {
    kind: "publish",
    text: "This ring is not on the relay yet. Cabal is uploading it. If this message stays, tap Upload my ring.",
  };
}

/**
 * Short-link URL fragment for a campaign (#c=<naddr>[&k=<key>]).
 * The key lives in the URL fragment ONLY — never in a query string (?k=...).
 */
export function campaignLinkFragment(campaign, relays = []) {
  const pubkey = campaignPubkey(campaign);
  if (!pubkey || !campaign?.id) throw new Error("campaignLinkFragment needs a campaign id and pubkey");
  const naddr = naddrEncode({ identifier: `cabal:${campaign.id}`, pubkey, relays });
  return hasCampaignKey(campaign) ? `#c=${naddr}&k=${campaign.key}` : `#c=${naddr}`;
}

// ---------------------------------------------------------------------------
// Compact invite link (Dec 2): #j=<campaignId>.<key as base64url>[.<relay host>]
// The ring's pubkey is derived from its key, so the link needs only the id
// and the key (~60 chars). The relay host is added only when the ring lives
// on a relay other than the default. Key stays in the fragment (never sent
// to a server). Old #c=<naddr> links keep working.
// ---------------------------------------------------------------------------
const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
export function hexToB64url(hex) {
  const bytes = hexToBytes(hex);
  let bits = 0, acc = 0, out = "";
  for (const b of bytes) {
    acc = (acc << 8) | b; bits += 8;
    while (bits >= 6) { bits -= 6; out += B64URL[(acc >> bits) & 63]; }
  }
  if (bits > 0) out += B64URL[(acc << (6 - bits)) & 63];
  return out;
}
export function b64urlToHex(str, byteLen = 32) {
  if (typeof str !== "string" || !/^[A-Za-z0-9_-]+$/.test(str)) return null;
  let bits = 0, acc = 0;
  const bytes = [];
  for (const ch of str) {
    acc = ((acc << 6) | B64URL.indexOf(ch)) & 0xffff; bits += 6;
    if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 255); }
  }
  if (bytes.length !== byteLen) return null;
  return bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
}
const CAMPAIGN_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const isDefaultRelay = (u) => DEFAULT_RELAYS.map(normalizeRelayUrl).includes(normalizeRelayUrl(u));

/** Compact invite fragment. Needs the campaign key. relays[0] = where the ring lives. */
export function compactLinkFragment(campaign, relays = []) {
  if (!hasCampaignKey(campaign) || !CAMPAIGN_ID_RE.test(campaign?.id ?? "")) throw new Error("compactLinkFragment needs a campaign id and key");
  const home = (relays ?? []).map(normalizeRelayUrl).filter(Boolean)[0];
  let host = "";
  if (home && !isDefaultRelay(home)) {
    const u = new URL(home);
    // Only a plain wss:// host fits the compact form; anything else uses the naddr link.
    if (u.protocol !== "wss:" || u.port || (u.pathname && u.pathname !== "/")) return campaignLinkFragment(campaign, relays);
    host = `.${u.hostname}`;
  }
  return `#j=${campaign.id}.${hexToB64url(campaign.key)}${host}`;
}

function parseCompactFragment(frag) {
  const v = new URLSearchParams(frag).get("j");
  if (!v) return null;
  const [id, k, ...hostParts] = v.split(".");
  const key = b64urlToHex(k);
  if (!CAMPAIGN_ID_RE.test(id ?? "") || !key || !isValidCampaignKey(key)) return null;
  const host = hostParts.join(".");
  const relay = host && /^[a-z0-9.-]+$/i.test(host) ? normalizeRelayUrl(`wss://${host}`) : null;
  return { naddr: null, decoded: null, campaignId: id, pubkey: getPublicKey(key), relays: relay ? [relay] : [], key };
}

/**
 * Parse a #c=<naddr>[&k=<key>] fragment (or full URL). Reads ONLY the fragment
 * after `#`, ignoring any query string so a key in `?` is never accepted.
 */
export function parseCampaignLinkFragment(input) {
  if (typeof input !== "string") return null;
  const hashIdx = input.indexOf("#");
  const frag = hashIdx >= 0 ? input.slice(hashIdx + 1) : input;
  const params = new URLSearchParams(frag);
  if (params.has("j")) return parseCompactFragment(frag);
  const naddr = params.get("c");
  if (!naddr) return null;
  const decoded = naddrDecode(naddr);
  if (!decoded || !decoded.identifier.startsWith("cabal:")) return null;
  const rawKey = params.get("k");
  const key = isValidCampaignKey(rawKey) ? rawKey : null;
  return { naddr, decoded, campaignId: decoded.identifier.slice(6), pubkey: decoded.pubkey, relays: (decoded.relays ?? []).map(renameRelayHost), key };
}

// ---------------------------------------------------------------------------
// Storage helpers (relays only — no per-user key store)
// ---------------------------------------------------------------------------
function storageOf(storage) {
  if (storage) return storage;
  try { if (globalThis.localStorage?.getItem) return globalThis.localStorage; } catch { /* none */ }
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}
const readJson = (st, k, fb) => { try { const r = st.getItem(k); return r == null ? fb : JSON.parse(r); } catch { return fb; } };
const writeJson = (st, k, v) => { try { st.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };

// ---------------------------------------------------------------------------
// Events (NIP-01) — all signed with the CAMPAIGN key
// ---------------------------------------------------------------------------
export const campaignAddress = (pubkey, campaignId) => `${KIND_CAMPAIGN}:${pubkey}:cabal:${campaignId}`;
const nowSec = () => Math.floor(Date.now() / 1000);

export async function eventId(ev) {
  const ser = JSON.stringify([0, ev.pubkey, ev.created_at, ev.kind, ev.tags, ev.content]);
  return bytesToHex(await sha256(ser));
}

/** template {kind,tags,content,created_at?} + campaign key -> signed event. */
export async function signEvent(template, skHex) {
  const pubkey = getPublicKey(skHex);
  const ev = {
    pubkey, created_at: template.created_at ?? nowSec(), kind: template.kind,
    tags: template.tags ?? [], content: template.content ?? "",
  };
  ev.id = await eventId(ev);
  ev.sig = await sign(ev.id, skHex);
  return ev;
}

/** Structure + id + signature check. Never throws. */
export async function verifyEvent(ev) {
  try {
    if (!ev || typeof ev !== "object") return false;
    if (!/^[0-9a-f]{64}$/.test(ev.id ?? "") || !/^[0-9a-f]{64}$/.test(ev.pubkey ?? "") || !/^[0-9a-f]{128}$/.test(ev.sig ?? "")) return false;
    if (!Number.isInteger(ev.created_at) || !Number.isInteger(ev.kind) || typeof ev.content !== "string") return false;
    if (!Array.isArray(ev.tags) || !ev.tags.every((t) => Array.isArray(t) && t.every((x) => typeof x === "string"))) return false;
    if ((await eventId(ev)) !== ev.id) return false;
    return await verify(ev.sig, ev.id, ev.pubkey);
  } catch { return false; }
}

// Public sync fields only. Both `nostr` (local bookkeeping) and `key` (the
// shared campaign write credential) are ALWAYS stripped before publishing.
const stripLocal = (o) => { const { nostr, key, ...rest } = o ?? {}; return rest; };

/**
 * V48/V58: format tags — a ring running one or more campaign formats tags its
 * events with one ["t", "cabal:format:<id>"] per running format so popularity
 * counting (src/popularity.mjs) can find them. Same id shape as FORMAT_ID_RE
 * in src/campaign-formats.mjs (kept local so nostr.mjs stays dependency-free).
 */
const FORMAT_ID_RE = /^fmt_[a-z0-9]{8}$/;

function extractCampaignFormatIds(campaign) {
  if (!campaign || typeof campaign !== "object" || Array.isArray(campaign)) return [];
  const out = [];
  const seen = new Set();
  const push = (v) => {
    if (typeof v !== "string") return;
    const id = v.trim().toLowerCase();
    if (!FORMAT_ID_RE.test(id) || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  push(campaign.formatId);
  if (Array.isArray(campaign.formatIds)) {
    for (const v of campaign.formatIds) push(v);
  }
  return out;
}

/** One ["t", "cabal:format:<id>"] tag per running format (normalized, deduped). */
export function formatTagsFor(campaign) {
  return extractCampaignFormatIds(campaign).map((id) => ["t", `cabal:format:${id}`]);
}

/** Legacy alias: first format tag for a campaign, or null. */
export function formatTagFor(campaign) {
  return formatTagsFor(campaign)[0] ?? null;
}

const withFormatTags = (tags, campaign) => {
  const fts = formatTagsFor(campaign);
  return fts.length ? [...tags, ...fts] : tags;
};

/**
 * Campaign event: kind 30378 (V81; legacy kind 30078 decodes but is never
 * published), d = cabal:<id>. Content = campaign v2 JSON (including
 * `createdBy`, `removedMembers`, `formatIds`, and `memberPubkeys` — the
 * membership doc — when present) WITHOUT `key` or `nostr`. Signed with
 * the campaign key. `stripLocal` strips only `nostr`/`key`, so
 * `memberPubkeys` rides through into the published doc.
 */
/**
 * Dec 5 — NIP-09 deletion request (kind 5). Relays that honour it erase the
 * listed events and, for an "a" address, every version of it up to this
 * request's created_at. Only events signed by the same key are erased.
 */
export const KIND_DELETION = 5;
export function deletionEvent({ address = null, eventIds = [], createdAt, reason = "" } = {}) {
  const tags = [];
  if (address) tags.push(["a", address], ["k", String(KIND_CAMPAIGN)]);
  for (const id of eventIds) if (/^[0-9a-f]{64}$/.test(id ?? "")) tags.push(["e", id]);
  return { kind: KIND_DELETION, created_at: createdAt ?? nowSec(), tags, content: reason };
}

export function campaignEvent(campaign, { createdAt } = {}) {
  const c = stripLocal(campaign);
  c.posts = (campaign.posts ?? []).map((p) => ({
    ...stripLocal(p),
    assists: (p.assists ?? []).map(stripLocal),
  }));
  return {
    kind: KIND_CAMPAIGN,
    created_at: createdAt ?? nowSec(),
    tags: withFormatTags([["d", `cabal:${campaign.id}`], ["t", "cabal"]], campaign),
    content: JSON.stringify(c),
  };
}

/**
 * Removal event: kind 30378 republish of the campaign with updated `members`
 * and `removedMembers`, WITHOUT `key`, and guaranteed strictly newer
 * `created_at` than the previous campaign event when `createdAt` is omitted.
 */
export function removalEvent(campaign, { createdAt } = {}) {
  const minCreatedAt = (campaign?.nostr?.createdAt ?? 0) + 1;
  const ts = createdAt ?? Math.max(nowSec(), minCreatedAt);
  return campaignEvent(campaign, { createdAt: ts });
}

/**
 * V58 adoption event: kind 30378 republish of the campaign with updated
 * `formatIds` and one ["t", "cabal:format:<id>"] tag per running format,
 * WITHOUT `key`, and guaranteed strictly newer `created_at` than the previous
 * campaign event when `createdAt` is omitted. Uses the shared campaign keypair.
 */
export function adoptionEvent(campaign, { createdAt } = {}) {
  const minCreatedAt = (campaign?.nostr?.createdAt ?? 0) + 1;
  const ts = createdAt ?? Math.max(nowSec(), minCreatedAt);
  return campaignEvent(campaign, { createdAt: ts });
}

/** Post event: kind 78 (NIP-78 app record; was kind 1 before V79), `a` -> campaign. Content = post JSON (no assists, no key). */
export function postEvent(campaign, post, { campaignPubkey: pkOpt, createdAt } = {}) {
  const pk = pkOpt ?? campaignPubkey(campaign);
  if (!pk) throw new Error("postEvent needs the campaign's pubkey");
  const { assists, ...rest } = stripLocal(post);
  return {
    kind: KIND_APP_RECORD,
    created_at: createdAt ?? nowSec(),
    tags: withFormatTags([["a", campaignAddress(pk, campaign.id)], ["t", "cabal"], ["cabal-post", post.id]], campaign),
    content: JSON.stringify(rest),
  };
}

/**
 * Enscryption event: kind 78 (NIP-78 app record; was kind 1 before V79),
 * `e` -> post event (when its id is known), `a` -> campaign.
 * Carries `cabal-post` = the post's id so merge matches even when the post only
 * lived inside the campaign JSON.
 */
export function encryptionEvent(campaign, post, assist, { campaignPubkey: pkOpt, postEventId, createdAt } = {}) {
  const pk = pkOpt ?? campaignPubkey(campaign);
  if (!pk) throw new Error("encryptionEvent needs the campaign's pubkey");
  const evId = postEventId ?? post?.nostr?.eventId;
  const tags = [];
  if (evId) tags.push(["e", evId]);
  tags.push(["a", campaignAddress(pk, campaign.id)], ["t", "cabal"], ["cabal-post", post.id]);
  for (const ft of formatTagsFor(campaign)) tags.push(ft);
  const { handle, note, url, quoteText, status, contributedAt, stats } = stripLocal(assist);
  return {
    kind: KIND_APP_RECORD, created_at: createdAt ?? nowSec(), tags,
    content: JSON.stringify({ handle, status, contributedAt, ...(note != null && { note }), ...(url && { url }), ...(quoteText && { quoteText }), ...(stats && { stats }) }),
  };
}

const tagVal = (ev, name) => ev.tags.find((t) => t[0] === name)?.[1];
const parseJson = (s) => { try { const v = JSON.parse(s); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; } };

/** Signed event -> { type, campaignId, campaignPubkey, postId?, data } | null. */
export function decodeEvent(ev) {
  if (!ev || !Array.isArray(ev.tags)) return null;
  // V81: campaign doc is kind 30378; legacy kind 30078 docs still decode
  // (back-compat read for rings published before this round). Publish ONLY
  // 30378 — see campaignEvent. A legacy doc merges exactly like a new one.
  if (ev.kind === KIND_CAMPAIGN || ev.kind === KIND_CAMPAIGN_LEGACY) {
    const d = tagVal(ev, "d");
    if (!d || !d.startsWith("cabal:")) return null;
    const data = parseJson(ev.content);
    return data ? { type: "campaign", campaignId: d.slice(6), campaignPubkey: ev.pubkey, data } : null;
  }
  // V79: kind 78 post/assist events AND legacy kind 1 post/assist events
  // (back-compat read for rings published before this round). Publish ONLY
  // kind 78 — see postEvent/encryptionEvent. A legacy event merges exactly
  // like a new one; the campaign doc (kind 30378, legacy 30078) also carries
  // the posts, so nothing is lost even though filtersForCampaign only
  // queries kind 78. V81: the `a` tag may address either campaign kind.
  if (ev.kind === KIND_APP_RECORD || ev.kind === KIND_LEGACY_NOTE) {
    const a = tagVal(ev, "a");
    const m = /^(?:30378|30078):([0-9a-f]{64}):cabal:(.+)$/.exec(a ?? "");
    const postId = tagVal(ev, "cabal-post");
    const data = parseJson(ev.content);
    if (!m || !data || !postId) return null;
    return { type: "handle" in data ? "assist" : "post", campaignId: m[2], campaignPubkey: m[1], postId, postEventId: tagVal(ev, "e"), data };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Merge (pure, idempotent) + client-side removal enforcement (§16b, §17c)
// ---------------------------------------------------------------------------
const PLATFORMS = ["x", "bluesky", "threads", "reddit", "instagram", "tiktok", "youtube", "other"];
const isHttp = (u) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } };
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : undefined);
const iso = (v) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : undefined);
const cloneCampaign = (c) => structuredClone(c);
const handleKey = (h) => String(h ?? "").trim().toLowerCase();

function cleanPost(d, fallbackCreated) {
  if (!/^pst_[a-z0-9]{3,32}$/.test(d?.id ?? "") || !str(d.author, 80) || !isHttp(d.url)) return null;
  const p = {
    id: d.id, author: str(d.author, 80), platform: PLATFORMS.includes(d.platform) ? d.platform : "other",
    url: d.url, createdAt: iso(d.createdAt) ?? fallbackCreated,
  };
  for (const [k, max] of [["authorName", 80], ["text", 2000], ["kind", 20]]) { const v = str(d[k], max); if (v) p[k] = v; }
  return p;
}
function cleanAssist(d) {
  const handle = str(d?.handle, 80)?.trim();
  if (!handle || !iso(d.contributedAt)) return null;
  const a = { handle, status: "contributed", contributedAt: d.contributedAt };
  if (d.url && isHttp(d.url)) a.url = d.url;
  for (const [k, max] of [["quoteText", 2000], ["note", 280]]) { const v = str(d[k], max); if (v != null) a[k] = v; }
  // V80j: self-reported engagement numbers (validated; labelled in the UI).
  const st = cleanStats(d.stats, null);
  if (st) a.stats = st;
  return a;
}
function cleanRemovedMembers(list) {
  if (!Array.isArray(list)) return [];
  const byHandle = new Map();
  for (const r of list) {
    const handle = str(r?.handle, 80)?.trim();
    const removedAt = iso(r?.removedAt);
    if (!handle || !removedAt) continue;
    const removedBy = str(r?.removedBy, 80)?.trim();
    const entry = { handle, removedAt, ...(removedBy ? { removedBy } : {}) };
    const k = handleKey(handle);
    const prev = byHandle.get(k);
    if (!prev || Date.parse(removedAt) >= Date.parse(prev.removedAt)) byHandle.set(k, entry);
  }
  return [...byHandle.values()];
}

/**
 * True when `handle` is in `campaign.removedMembers` AND `timestamp`
 * (Unix seconds number or ISO string) is strictly after `removedAt`.
 * Past writes (timestamp <= removedAt) return false so history stays.
 */
export function isRemovedAt(campaign, handle, timestamp) {
  if (!campaign || !handle || !Array.isArray(campaign.removedMembers)) return false;
  const key = handleKey(handle);
  const entry = campaign.removedMembers.find((r) => r && handleKey(r.handle) === key);
  if (!entry) return false;
  const removedMs = Date.parse(entry.removedAt);
  if (Number.isNaN(removedMs)) return false;
  const tsMs = typeof timestamp === "number" ? timestamp * 1000 : Date.parse(timestamp);
  if (Number.isNaN(tsMs)) return false;
  return tsMs > removedMs;
}

function pruneRemovedFutureWrites(c) {
  if (!Array.isArray(c.removedMembers) || !c.removedMembers.length) return;
  c.posts = (c.posts ?? []).filter((p) => !isRemovedAt(c, p.author, p.nostr?.createdAt ?? p.createdAt));
  for (const p of c.posts) {
    if (Array.isArray(p.assists)) {
      p.assists = p.assists.filter((a) => !isRemovedAt(c, a.handle, a.nostr?.createdAt ?? a.contributedAt));
    }
  }
}

/**
 * applyRelayEvents(localCampaigns, events, opts?) -> { campaigns, applied, rejected, seenIds }
 *  - V81: post/assist events must be signed by a member pubkey listed on
 *    the campaign's membership doc (`memberPubkeys`); a campaign with NO
 *    memberPubkeys (pre-V81 ring) still accepts campaign-key-signed events
 *    exactly as before. Campaign events must still be signed by the
 *    campaign's keypair (sameAuthority, unchanged).
 *  - Idempotent and order-independent. Dedupes by event id.
 *  - Campaign event replaces metadata (including `members`, `createdBy`,
 *    `removedMembers`) only when `created_at` is newer.
 *  - Local `campaign.key` is NEVER overwritten or adopted from a relay event.
 *  - Removal enforcement (§17c): future writes (posts/assists) from handles
 *    in `removedMembers` with `created_at` after `removedAt` are dropped;
 *    past content stays.
 */
export function applyRelayEvents(localCampaigns, events, opts = {}) {
  const campaigns = (Array.isArray(localCampaigns) ? localCampaigns : []).map(cloneCampaign);
  const byId = new Map(campaigns.map((c) => [c.id, c]));
  const seen = new Set();
  const rejected = [];
  let applied = 0;
  const decoded = [];
  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev?.id || seen.has(ev.id)) continue;
    seen.add(ev.id);
    const d = decodeEvent(ev);
    if (!d) { rejected.push({ id: ev.id, reason: "undecodable" }); continue; }
    decoded.push({ ev, d });
  }
  const rank = { campaign: 0, post: 1, assist: 2 };
  decoded.sort((x, y) => rank[x.d.type] - rank[y.d.type] || x.ev.created_at - y.ev.created_at || (x.ev.id < y.ev.id ? -1 : 1));

  const sameAuthority = (c, pk) => {
    const known = campaignPubkey(c);
    return !known || known === pk;
  };

  for (const { ev, d } of decoded) {
    if (d.type === "campaign") {
      const raw = d.data;
      if (raw.id !== undefined && raw.id !== d.campaignId) { rejected.push({ id: ev.id, reason: "id-mismatch" }); continue; }
      let c = byId.get(d.campaignId);
      if (!c) {
        if (opts.wantIds && !opts.wantIds.includes(d.campaignId)) { rejected.push({ id: ev.id, reason: "not-wanted" }); continue; }
        c = { id: d.campaignId, posts: [], members: [], removedMembers: [], createdAt: iso(raw.createdAt) ?? new Date(ev.created_at * 1000).toISOString() };
        campaigns.push(c); byId.set(c.id, c);
      } else if (!sameAuthority(c, ev.pubkey)) { rejected.push({ id: ev.id, reason: "wrong-author" }); continue; }
      const have = c.nostr?.createdAt ?? 0;
      const first = !c.nostr;
      if (!first && ev.created_at <= have) { rejected.push({ id: ev.id, reason: "stale" }); continue; }
      const localKey = c.key;
      // metadata replace (never `key`, never the posts array wholesale)
      for (const k of ["game", "title", "members", "window", "anchorPost", "demo"]) if (k in raw) c[k] = raw[k];
      // V80n: the ring's post calendar (validated; personal "done" state stays local).
      if (Array.isArray(raw.plan)) c.plan = cleanPlan(raw.plan);
      // Dec 5: the creator deleted the ring. Members' Cabals remove it on sync.
      if (raw.deleted === true) { c.deleted = true; c.deletedAt = iso(raw.deletedAt) ?? new Date(ev.created_at * 1000).toISOString(); }
      // V48/V58: adopt validated format ids (mapping legacy raw.formatId ->
      // first entry of formatIds and dropping the legacy key) so a ring synced
      // from a relay keeps its template links and tags future events.
      c.formatIds = extractCampaignFormatIds(raw);
      delete c.formatId;
      if (typeof raw.createdBy === "string" && raw.createdBy.trim()) c.createdBy = str(raw.createdBy, 80).trim();
      if ("removedMembers" in raw) c.removedMembers = cleanRemovedMembers(raw.removedMembers);
      // V81: adopt the membership doc — memberPubkeys() validates 64-hex,
      // dedupes, and caps at 50 (src/membership.mjs). Only when the field
      // is present: an older doc without it leaves the local list untouched,
      // so a legacy ring never gains or loses members by omission.
      if ("memberPubkeys" in raw) c.memberPubkeys = memberPubkeys(raw);
      if (typeof raw.createdAt === "string" && !c.createdAt) c.createdAt = raw.createdAt;
      if (localKey !== undefined) c.key = localKey; else delete c.key;
      c.nostr = { pubkey: ev.pubkey, eventId: ev.id, createdAt: ev.created_at };
      c.posts = c.posts ?? [];
      for (const rp of Array.isArray(raw.posts) ? raw.posts : []) {
        const p = cleanPost(rp, c.createdAt);
        if (!p) continue;
        if (isRemovedAt(c, p.author, p.createdAt)) continue;
        const i = c.posts.findIndex((x) => x.id === p.id);
        const assists = (Array.isArray(rp.assists) ? rp.assists : []).map(cleanAssist).filter(Boolean);
        if (i < 0) c.posts.push({ ...p, assists: [] });
        const post = c.posts.find((x) => x.id === p.id);
        post.assists = post.assists ?? [];
        for (const a of assists) {
          if (isRemovedAt(c, a.handle, a.contributedAt)) continue;
          if (!post.assists.some((x) => handleKey(x.handle) === handleKey(a.handle))) post.assists.push(a);
        }
      }
      pruneRemovedFutureWrites(c);
      c.posts.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.id < b.id ? -1 : 1));
      if (opts.normalize) {
        const n = opts.normalize(c);
        if (n) {
          if (localKey !== undefined) n.key = localKey; else delete n.key;
          byId.set(c.id, n);
          campaigns[campaigns.indexOf(c)] = n;
        }
      }
      applied++;
      continue;
    }

    const c = byId.get(d.campaignId);
    if (!c) { rejected.push({ id: ev.id, reason: "orphan" }); continue; }
    // V81: per-member signing. When the campaign carries a membership doc,
    // a post/assist is accepted only from a listed member pubkey — and the
    // `a` tag must still address this campaign's key (sameAuthority).
    // LEGACY FALLBACK: a campaign with NO memberPubkeys (pre-V81 ring)
    // accepts events signed by the campaign key exactly as before, so old
    // rings keep working. Revocation is forward-looking: a removed
    // pubkey's past writes stay, its future writes are rejected here.
    const members = memberPubkeys(c);
    const memberWrite = members.length > 0
      ? members.includes(ev.pubkey) && sameAuthority(c, d.campaignPubkey)
      : ev.pubkey === d.campaignPubkey && sameAuthority(c, ev.pubkey);
    if (!memberWrite) {
      rejected.push({ id: ev.id, reason: "wrong-author" });
      continue;
    }
    if (d.type === "post") {
      const p = cleanPost(d.data, new Date(ev.created_at * 1000).toISOString());
      if (!p || p.id !== d.postId) { rejected.push({ id: ev.id, reason: "bad-post" }); continue; }
      if (isRemovedAt(c, p.author, ev.created_at)) { rejected.push({ id: ev.id, reason: "removed-member" }); continue; }
      const i = c.posts.findIndex((x) => x.id === p.id);
      const meta = { pubkey: ev.pubkey, eventId: ev.id, createdAt: ev.created_at };
      if (i < 0) { c.posts.push({ ...p, assists: [], nostr: meta }); applied++; }
      else {
        const old = c.posts[i];
        if (old.nostr?.createdAt >= ev.created_at && old.nostr?.eventId !== ev.id) { rejected.push({ id: ev.id, reason: "stale" }); continue; }
        c.posts[i] = { ...old, ...p, assists: old.assists ?? [], nostr: meta }; applied++;
      }
      c.posts.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.id < b.id ? -1 : 1));
    } else {
      let post = c.posts.find((x) => x.id === d.postId) ?? (d.postEventId ? c.posts.find((x) => x.nostr?.eventId === d.postEventId) : null);
      if (!post) { rejected.push({ id: ev.id, reason: "orphan-post" }); continue; }
      const a = cleanAssist(d.data);
      if (!a) { rejected.push({ id: ev.id, reason: "bad-assist" }); continue; }
      if (isRemovedAt(c, a.handle, ev.created_at)) { rejected.push({ id: ev.id, reason: "removed-member" }); continue; }
      const r = upsertAssist(post, a, ev.pubkey, ev.created_at, ev.id);
      if (r === true) applied++; else rejected.push({ id: ev.id, reason: r });
    }
  }
  return { campaigns, applied, rejected, seenIds: [...seen] };
}

function upsertAssist(post, a, pubkey, createdAt, eventId) {
  post.assists = post.assists ?? [];
  const i = post.assists.findIndex((x) => handleKey(x.handle) === handleKey(a.handle));
  const meta = { pubkey, createdAt, ...(eventId && { eventId }) };
  if (i < 0) { post.assists.push({ ...a, nostr: meta }); return true; }
  const old = post.assists[i];
  if (old.nostr && old.nostr.createdAt >= createdAt && old.nostr.eventId !== eventId) return "stale";
  post.assists[i] = { ...old, ...a, nostr: meta };
  return true;
}

/**
 * Offline fallback: a link snapshot (campaign decoded from #c=) is just a
 * campaign. It loads with no relay at all, and later relay events merge on
 * top without clobbering it. Returns the campaigns list including the snapshot.
 */
export function loadSnapshot(localCampaigns, snapshot) {
  if (!snapshot || typeof snapshot !== "object" || !snapshot.id) return localCampaigns ?? [];
  const list = Array.isArray(localCampaigns) ? localCampaigns : [];
  return list.some((c) => c.id === snapshot.id) ? list : [...list, cloneCampaign(snapshot)];
}

/** Relay filters to fetch a campaign. Without the campaign pubkey we find the campaign event first.
 * V81: opts { since, limit } add `since`/`limit` to the filters when given
 * (incremental sync — see syncCampaign); omitted entirely when absent, so
 * the first fetch (no watermark) still fetches full state. */
export function filtersForCampaign(campaignId, pubkey, { since, limit } = {}) {
  // V81: the campaign-doc filter queries BOTH kinds — a legacy ring's doc
  // is kind 30078, and querying only 30378 would make legacy rings
  // unfetchable. (The V79 precedent — legacy kind 1 posts NOT queried
  // because the campaign doc carries the posts — does not apply here; the
  // doc itself moved.)
  const f = [{ kinds: [KIND_CAMPAIGN, KIND_CAMPAIGN_LEGACY], "#d": [`cabal:${campaignId}`] }];
  if (pubkey) {
    f[0].authors = [pubkey];
    // V79: kinds [30378, 78] — posts/assists moved from kind 1 to kind 78.
    // Legacy kind 1 events are NOT queried (decodeEvent still accepts them
    // if they arrive another way); the campaign doc carries the posts, so
    // legacy rings are not stranded by the narrower filter.
    // V81 DECISION (Track C, closing Track A's open item): the posts filter
    // has NO `authors` — only kinds + the `#a` campaign-address tag.
    // Member-signed posts are authored by member keys, not the campaign
    // key, so `authors: [campaign pubkey]` would silently miss them.
    // The `#a` tag already scopes precisely to this campaign (it embeds
    // the campaign pubkey + id). The rejected alternative — passing the
    // membership list in — goes stale: members join after the link is
    // issued, and a stale authors list would silently miss a new member's
    // posts. Enforcement is client-side anyway (applyRelayEvents rejects
    // non-member writes against the membership doc). The campaign-doc
    // filter above KEEPS `authors: [pubkey]` because the doc / membership
    // doc are still signed by the campaign key.
    f.push({ kinds: [KIND_APP_RECORD], "#a": [campaignAddress(pubkey, campaignId)] });
  }
  if (Number.isInteger(since) && since > 0) for (const x of f) x.since = since;
  if (Number.isInteger(limit) && limit > 0) for (const x of f) x.limit = limit;
  return f;
}

// ---------------------------------------------------------------------------
// Relay list (localStorage cabal.v2.relays)
// ---------------------------------------------------------------------------
export function normalizeRelayUrl(u) {
  try {
    const url = new URL(String(renameRelayHost(u)).trim());
    if (url.protocol !== "wss:" && url.protocol !== "ws:") return null;
    if (url.protocol === "ws:" && !/^(localhost|127\.0\.0\.1)$/.test(url.hostname)) return null;
    return url.href.replace(/\/$/, "");
  } catch { return null; }
}
/** { configured:boolean, relays:string[] } — "never configured" is distinct from an empty list the user chose. */
export function loadRelays(storage) {
  const st = storageOf(storage);
  const raw = readJson(st, STORAGE_KEYS.relays, null);
  if (!Array.isArray(raw)) return { configured: false, relays: [] };
  return { configured: true, relays: [...new Set(raw.map(normalizeRelayUrl).filter(Boolean))] };
}
export function saveRelays(relays, storage) {
  const list = [...new Set((relays ?? []).map(normalizeRelayUrl).filter(Boolean))];
  writeJson(storageOf(storage), STORAGE_KEYS.relays, list);
  return list;
}
export const addRelay = (url, storage) => {
  const u = normalizeRelayUrl(url);
  if (!u) return { ok: false, error: "A relay address starts with wss://." };
  return { ok: true, relays: saveRelays([...loadRelays(storage).relays, u], storage) };
};
export const removeRelay = (url, storage) => saveRelays(loadRelays(storage).relays.filter((r) => r !== url), storage);
/** Opt-in: the user taps "Use the suggested relays". Nothing is published until they do. */
export const useDefaultRelays = (storage) => saveRelays([...DEFAULT_RELAYS], storage);

// ---------------------------------------------------------------------------
// V81 — relay adoption (V80 folded in): union fetch + adopt-on-success.
// The user deliberately opened this ring's invite link, and adoption is
// visible (the relay appears in the Relays panel) + reversible (Remove
// button) — that is the consent basis; see tasks/v81-relay-adoption.md.
// A dead/unreachable relay in a link is NEVER adopted: only relays that
// actually answered a fetch are adoptable.
// ---------------------------------------------------------------------------
/** Deduped, normalized union of configured + link relays (order preserved). Pure. */
export function unionRelays(configured, linkRelays) {
  return [...new Set([...(configured ?? []), ...(linkRelays ?? [])].map(normalizeRelayUrl).filter(Boolean))];
}
/** Only the link relays that actually answered a fetch. Pure. */
export function adoptableRelays(linkRelays, answeredRelays) {
  const answered = new Set((answeredRelays ?? []).map(normalizeRelayUrl).filter(Boolean));
  return [...new Set((linkRelays ?? []).map(normalizeRelayUrl).filter(Boolean))].filter((u) => answered.has(u));
}
/** Persist the answered link relays into the stored list. Returns { added, relays }. */
export function adoptLinkRelays(storage, linkRelays, answeredRelays) {
  const current = loadRelays(storage).relays;
  const added = adoptableRelays(linkRelays, answeredRelays).filter((u) => !current.includes(u));
  if (!added.length) return { added: [], relays: current };
  return { added, relays: saveRelays([...current, ...added], storage) };
}

/**
 * V81 — per-campaign rendezvous persistence (localStorage `cabal.v2.rendezvous`,
 * a JSON map campaignId -> [relay urls]). The rendezvous relay is the relay
 * the ring lives on (taken from the invite link, adopted on success); it is
 * per-campaign, localStorage-only, and the relays themselves are the adopted
 * link relays, so they stay visible and removable in the Relays panel —
 * there is no second, hidden relay list. Pure storage helpers.
 */
export function getRendezvousRelays(storage, campaignId) {
  const map = readJson(storageOf(storage), STORAGE_KEYS.rendezvous, null);
  if (!map || typeof map !== "object" || Array.isArray(map) || !Array.isArray(map[campaignId])) return [];
  return [...new Set(map[campaignId].map(normalizeRelayUrl).filter(Boolean))];
}
/** Store (or clear, when `relays` is empty) the rendezvous relays for one campaign. Returns the stored list. */
export function setRendezvousRelays(storage, campaignId, relays) {
  const st = storageOf(storage);
  const map = readJson(st, STORAGE_KEYS.rendezvous, null);
  const next = (map && typeof map === "object" && !Array.isArray(map)) ? { ...map } : {};
  const list = [...new Set((relays ?? []).map(normalizeRelayUrl).filter(Boolean))];
  if (list.length) next[campaignId] = list; else delete next[campaignId];
  writeJson(st, STORAGE_KEYS.rendezvous, next);
  return list;
}

// ---------------------------------------------------------------------------
// NIP-42 AUTH (V79)
// ---------------------------------------------------------------------------
/** Prefix relays use in OK / CLOSED when an operation needs AUTH first. */
const AUTH_REQUIRED_PREFIX = "auth-required: ";

/**
 * Build a NIP-42 AUTH event: kind 22242, ephemeral, tags ["relay", url] and
 * ["challenge", challenge], created_at = now, signed with the given secret
 * key (the shared CAMPAIGN key — the ring authenticates as its own author).
 * Pure (async only for signing). Never logs or stores the key.
 */
export async function authEvent(relayUrl, challenge, secretKey) {
  if (typeof relayUrl !== "string" || !relayUrl || typeof challenge !== "string" || !challenge) {
    throw new Error("authEvent needs a relay URL and a challenge string");
  }
  return signEvent({
    kind: KIND_AUTH,
    tags: [["relay", relayUrl], ["challenge", challenge]],
    content: "",
  }, secretKey);
}

/**
 * Normalize a createRelayClient / publish / fetch `auth` option into
 * { secretKey } | { signer } | null. Two seams, same result:
 *  - a 64-char hex secret key (the campaign key) — the client signs kind
 *    22242 itself via authEvent();
 *  - a signer function (relayUrl, challenge) => signed kind 22242 event
 *    (sync or async) — for callers that hold the key elsewhere.
 * Throws on any other shape so a miswired credential fails loud, not silent.
 */
function normalizeAuth(auth) {
  if (auth == null) return null;
  if (typeof auth === "string") {
    if (!isValidSecretKey(auth)) throw new Error("auth secret key must be a valid 64-char hex secret key");
    return { secretKey: auth };
  }
  if (typeof auth === "function") return { signer: auth };
  throw new Error("auth must be a campaign secret-key hex string or a signer function (relayUrl, challenge) => signed kind 22242 event");
}

/** Resolve one auth credential into a signed kind 22242 event. */
async function signAuthEvent(auth, relayUrl, challenge) {
  if (auth.signer) {
    const ev = await auth.signer(relayUrl, challenge);
    if (!ev || ev.kind !== KIND_AUTH) throw new Error("auth signer must return a signed kind 22242 event");
    return ev;
  }
  return authEvent(relayUrl, challenge, auth.secretKey);
}

/** The campaign key to authenticate with for `campaignId`, or null (read-only ring — fetch stays unauthenticated, best effort). */
function authKeyFor(localCampaigns, campaignId) {
  const c = (localCampaigns ?? []).find((x) => x && x.id === campaignId);
  return hasCampaignKey(c) ? c.key : null;
}

// V81: session-scoped ephemeral AUTH key for read-only fetches. The
// rendezvous relay requires AUTH to subscribe at all; a read-only ring has
// no key, so without this its fetch fails with "auth-required". One keypair
// per session (module-level, generated lazily), NEVER stored — it proves
// nothing about membership, it just gives the relay a stable identity to
// rate-limit. Only USED when a relay demands AUTH (see ensureAuthed).
let ephemeralKeypair = null;
function ephemeralAuth() {
  if (!ephemeralKeypair) {
    const secret = generateSecretKey();
    ephemeralKeypair = { secret, pubkey: getPublicKey(secret) };
  }
  return ephemeralKeypair.secret;
}

// ---------------------------------------------------------------------------
// Relay client (vanilla WebSocket; best-effort; a down relay never throws)
// ---------------------------------------------------------------------------
export function createRelayClient({ relays: relaysIn = [], WebSocketImpl = globalThis.WebSocket, timeoutMs = 6000, deadCooldownMs = 60000, onStatus, auth: authOpt = null } = {}) {
  const clientAuth = normalizeAuth(authOpt);
  const relays = [...new Set((relaysIn ?? []).map(renameRelayHost))];
  const conns = new Map();
  // V76: a relay that failed to connect (or dropped) is not re-dialled until
  // the cooldown elapses, so one dead default costs one timeout per session
  // instead of one per sync op. Session-scoped only; a reload retries.
  const deadSince = new Map();
  const state = {};
  const setState = (u, s) => { state[u] = s; try { onStatus?.({ ...state }); } catch { /* ui bug must not break sync */ } };

  function connect(url) {
    if (conns.has(url)) return conns.get(url).ready;
    const since = deadSince.get(url);
    if (since != null && Date.now() - since < deadCooldownMs) {
      setState(url, "unreachable");
      return Promise.resolve(null);
    }
    const c = { ws: null, listeners: new Set(), challenge: null, authed: false, authedWith: null, authPromise: null, challengeWaiters: new Set() };
    c.ready = new Promise((resolve) => {
      let settled = false;
      const done = (ok) => { if (!settled) { settled = true; clearTimeout(timer); setState(url, ok ? "connected" : "unreachable"); if (!ok) { conns.delete(url); deadSince.set(url, Date.now()); } resolve(ok ? c : null); } };
      const timer = setTimeout(() => { try { c.ws?.close(); } catch { /* ignore */ } done(false); }, timeoutMs);
      setState(url, "connecting");
      try {
        if (!WebSocketImpl) return done(false);
        c.ws = new WebSocketImpl(url);
        c.ws.onopen = () => done(true);
        c.ws.onerror = () => done(false);
        c.ws.onclose = () => { if (!settled) done(false); else { conns.delete(url); deadSince.set(url, Date.now()); setState(url, "unreachable"); } };
        c.ws.onmessage = (m) => {
          let msg; try { msg = JSON.parse(m.data); } catch { return; }
          // V79 NIP-42: ["AUTH", challenge] — remember the challenge and, when
          // the client was constructed with an auth credential, answer it at
          // once so later publish/fetch ops are already authenticated.
          if (msg[0] === "AUTH" && typeof msg[1] === "string") { noteChallenge(c, url, msg[1]); return; }
          for (const l of c.listeners) l(msg);
        };
      } catch { done(false); }
    });
    conns.set(url, c);
    return c.ready;
  }
  const rid = () => Math.random().toString(36).slice(2, 10);

  // V79 NIP-42 helpers (per connection; `auth` is a normalized credential).
  // Credential identity for the authed-memo: the secret-key hex string, or
  // the signer function reference (a fresh normalized wrapper must NOT
  // count as a different credential, or every op would re-AUTH).
  const authIdOf = (a) => a.secretKey ?? a.signer;
  function noteChallenge(c, url, challenge) {
    c.challenge = challenge;
    for (const w of c.challengeWaiters) w(challenge);
    c.challengeWaiters.clear();
    if (clientAuth) authenticateConn(c, url, challenge, clientAuth).catch(() => { /* best-effort; the op retry covers a failed AUTH */ });
  }
  /** Wait for the relay's AUTH challenge (bounded); null when none arrives. Only used after a relay has said it wants AUTH. */
  function waitForChallenge(c, ms) {
    if (c.challenge) return Promise.resolve(c.challenge);
    return new Promise((resolve) => {
      const res = (ch) => { clearTimeout(t); resolve(ch); };
      const t = setTimeout(() => { c.challengeWaiters.delete(res); resolve(null); }, ms);
      c.challengeWaiters.add(res);
    });
  }
  /** Sign kind 22242 for `challenge` and send ["AUTH", event]; resolves true when the relay OKs it. Memoized per connection+credential. */
  async function authenticateConn(c, url, challenge, auth) {
    if (c.authed && c.authedWith === authIdOf(auth)) return true;
    if (c.authPromise) return c.authPromise;
    const ch = challenge ?? c.challenge;
    if (!ch) return false;
    c.authPromise = (async () => {
      try {
        const ev = await signAuthEvent(auth, url, ch);
        const ok = await new Promise((resolve) => {
          const t = setTimeout(() => { c.listeners.delete(l); resolve(false); }, timeoutMs);
          const l = (msg) => { if (msg[0] === "OK" && msg[1] === ev.id) { clearTimeout(t); c.listeners.delete(l); resolve(!!msg[2]); } };
          c.listeners.add(l);
          try { c.ws.send(JSON.stringify(["AUTH", ev])); } catch { clearTimeout(t); c.listeners.delete(l); resolve(false); }
        });
        if (ok) { c.authed = true; c.authedWith = authIdOf(auth); }
        return ok;
      } catch { return false; }
      finally { c.authPromise = null; }
    })();
    return c.authPromise;
  }
  /**
   * Authenticate this connection before an op when a credential is available
   * (per-op `auth` wins over the construction-time one) and the relay has
   * already sent a challenge. Returns false with no delay when there is no
   * credential or no challenge yet — the op is sent anyway and the
   * "auth-required: " retry below covers a relay that demands AUTH.
   */
  async function ensureAuthed(c, url, opAuth) {
    const a = opAuth != null ? normalizeAuth(opAuth) : clientAuth;
    if (!a) return false;
    if (c.authed && c.authedWith === authIdOf(a)) return true;
    if (c.authPromise) { await c.authPromise; return c.authed && c.authedWith === authIdOf(a); }
    if (c.challenge) return authenticateConn(c, url, c.challenge, a);
    return false;
  }
  /** One EVENT send + OK wait. On "auth-required: " rejection, authenticate once and retry the send once. */
  async function publishOnce(c, url, ev, opAuth, retried = false) {
    return new Promise((resolve) => {
      const t = setTimeout(() => { c.listeners.delete(l); resolve({ ok: false, message: "no reply" }); }, timeoutMs);
      const l = (msg) => {
        if (msg[0] !== "OK" || msg[1] !== ev.id) return;
        const ok = !!msg[2];
        const message = String(msg[3] ?? "");
        const needsAuth = !ok && !retried && message.startsWith(AUTH_REQUIRED_PREFIX) && (opAuth != null || clientAuth);
        clearTimeout(t); c.listeners.delete(l);
        if (!needsAuth) { resolve({ ok, message }); return; }
        (async () => {
          try {
            const ch = c.challenge ?? (await waitForChallenge(c, Math.min(timeoutMs, 1000)));
            const authed = ch ? await authenticateConn(c, url, ch, opAuth != null ? normalizeAuth(opAuth) : clientAuth) : false;
            resolve(authed ? await publishOnce(c, url, ev, opAuth, true) : { ok: false, message });
          } catch { resolve({ ok: false, message }); }
        })();
      };
      c.listeners.add(l);
      try { c.ws.send(JSON.stringify(["EVENT", ev])); } catch { clearTimeout(t); c.listeners.delete(l); resolve({ ok: false, message: "send failed" }); }
    });
  }
  /** One REQ + EOSE wait, collecting verified events into `byId`. On "auth-required: " CLOSED, authenticate once and retry the REQ once. */
  async function fetchOnce(c, url, filters, waitMs, opAuth, byId, retried = false) {
    const sub = rid();
    await new Promise((resolve) => {
      const pending = [];
      let done = false;
      const finish = async () => {
        if (done) return; done = true;
        clearTimeout(t); c.listeners.delete(l);
        try { c.ws.send(JSON.stringify(["CLOSE", sub])); } catch { /* ignore */ }
        await Promise.all(pending); resolve();
      };
      const t = setTimeout(finish, waitMs);
      const l = (msg) => {
        if (msg[1] !== sub) return;
        if (msg[0] === "EVENT" && msg[2] && !byId.has(msg[2].id)) {
          pending.push(verifyEvent(msg[2]).then((ok) => { if (ok) byId.set(msg[2].id, msg[2]); }));
        } else if (msg[0] === "EOSE") finish();
        else if (msg[0] === "CLOSED") {
          const reason = String(msg[2] ?? "");
          const needsAuth = !retried && reason.startsWith(AUTH_REQUIRED_PREFIX) && (opAuth != null || clientAuth);
          if (!needsAuth) { finish(); return; }
          if (done) return; done = true;
          clearTimeout(t); c.listeners.delete(l);
          (async () => {
            try {
              const ch = c.challenge ?? (await waitForChallenge(c, Math.min(timeoutMs, 1000)));
              const authed = ch ? await authenticateConn(c, url, ch, opAuth != null ? normalizeAuth(opAuth) : clientAuth) : false;
              if (authed) await fetchOnce(c, url, filters, waitMs, opAuth, byId, true);
            } catch { /* best-effort; partial results stand */ }
            resolve();
          })();
        }
      };
      c.listeners.add(l);
      try { c.ws.send(JSON.stringify(["REQ", sub, ...filters])); } catch { finish(); }
    });
  }

  return {
    status: () => ({ ...state }),
    /**
     * V79: authenticate one relay connection as the construction-time auth
     * credential (campaign key). Resolves false when no auth was configured,
     * the relay is unreachable, or no AUTH challenge arrived in time.
     */
    async authenticate(url) {
      const c = await connect(url);
      if (!c || !clientAuth) return false;
      const ch = c.challenge ?? (await waitForChallenge(c, Math.min(timeoutMs, 1000)));
      if (!ch) return false;
      return authenticateConn(c, url, ch, clientAuth);
    },
    async publish(ev, { auth: opAuth } = {}) {
      const results = {};
      await Promise.all(relays.map(async (url) => {
        const c = await connect(url);
        if (!c) { results[url] = { ok: false, message: "unreachable" }; return; }
        await ensureAuthed(c, url, opAuth);
        results[url] = await publishOnce(c, url, ev, opAuth);
      }));
      return results;
    },
    async fetch(filters, { waitMs = timeoutMs, auth: opAuth } = {}) {
      const byId = new Map();
      await Promise.all(relays.map(async (url) => {
        const c = await connect(url);
        if (!c) return;
        await ensureAuthed(c, url, opAuth);
        await fetchOnce(c, url, filters, waitMs, opAuth, byId);
      }));
      return [...byId.values()];
    },
    close() { for (const c of conns.values()) { try { c.ws?.close(); } catch { /* ignore */ } } conns.clear(); },
  };
}

/** Honest one-line status: "never configured" | "unreachable" | "connected (n of m)" | "not tried yet". */
export function relayStatus(configured, relays, statusMap) {
  if (!configured) return { label: "Not set up yet. Cabal turns on the Cabal Relay when you open a ring.", kind: "none" };
  if (!relays.length) return { label: "Sync is off. You removed all relays. Your rings stay in this browser only.", kind: "none" };
  const vals = relays.map((r) => statusMap?.[r]);
  const up = vals.filter((v) => v === "connected").length;
  if (up) return { label: relays.length === 1 ? "Connected." : `Connected to ${up} of ${relays.length} relays.`, kind: "ok" };
  if (vals.every((v) => v === "unreachable")) return { label: "Cannot connect. Your rings still work in this browser.", kind: "down" };
  if (vals.some((v) => v === "connecting")) return { label: "Connecting…", kind: "wait" };
  return { label: "Not checked yet.", kind: "idle" };
}

/**
 * V81 — incremental-sync watermark. Pure: returns a clone with
 * `nostr.lastSeenAt` raised to `maxCreatedAt` (never lowered, never set
 * from a non-positive value). The watermark is the max `created_at` seen
 * from the relay; the next sync passes it as `since`, so the ring never
 * re-fetches full state. Merge is idempotent, so events equal to the
 * watermark re-arriving (Nostr `since` is inclusive) is fine.
 */
export function stampWatermark(campaign, maxCreatedAt) {
  if (!campaign || typeof campaign !== "object") return campaign;
  if (!Number.isInteger(maxCreatedAt) || maxCreatedAt <= 0) return campaign;
  const c = structuredClone(campaign);
  const prev = Number.isInteger(c.nostr?.lastSeenAt) ? c.nostr.lastSeenAt : 0;
  c.nostr = { ...(c.nostr ?? {}), lastSeenAt: Math.max(prev, maxCreatedAt) };
  return c;
}

/** The stored watermark for a campaign (0 = never synced = first fetch has no watermark, fetches full state). */
export const lastSeenAt = (campaign) =>
  Number.isInteger(campaign?.nostr?.lastSeenAt) ? campaign.nostr.lastSeenAt : 0;

/**
 * One sync pass for one campaign: fetch -> decrypt -> merge. Returns the new
 * campaigns list; on any relay trouble it returns local state untouched
 * (best-effort). The result is the applyRelayEvents result PLUS an additive
 * `decryptFailed: n` — the count of fetched events that were encrypted but
 * could not be decrypted (dropped before merge; a wrong/rotated key shows
 * up here, not as a merge error).
 * V81: incremental — when the campaign carries a `nostr.lastSeenAt`
 * watermark the fetch passes `since` + a `limit` (default 500, overridable
 * via opts.limit) and stamps the max `created_at` seen back into
 * `nostr.lastSeenAt` after a successful fetch+merge. V81: `opts.memberSigner`
 * (a (relayUrl, challenge) => signed kind 22242 event function built from
 * the member secret key, wired by the coordinator) is the NIP-42 auth
 * credential when supplied; without it, falls back to the existing
 * campaign-key auth exactly as before. Never constructs a member-key
 * signer here — the seam is the contract (Track A owns membership.mjs).
 * V81: read-only fetches AUTH with a session-scoped EPHEMERAL keypair
 * (generated once, never stored, never a member). The rendezvous relay
 * requires AUTH to subscribe at all, and a read-only ring has no key —
 * without this, discovery/fetch of a ring you haven't joined would fail
 * with "auth-required". The ephemeral key proves nothing about
 * membership; it just gives the relay a stable identity to rate-limit.
 * It is only USED when a relay demands AUTH (see ensureAuthed).
 */
export async function syncCampaign(client, localCampaigns, campaignId, pubkey, opts = {}) {
  const local = localCampaigns ?? [];
  try {
    const known = pubkey ?? campaignPubkey(local.find((c) => c.id === campaignId));
    // V79: fetch authenticates as the ring when this browser holds the
    // campaign key (NIP-42 AUTH, per-op `auth`); read-only rings fetch
    // unauthenticated, best effort. opts.auth overrides the local key.
    // V81: opts.memberSigner wins over both — member-key AUTH, same seam
    // as createRelayClient's `auth` signer function. V81: when no credential
    // exists at all (read-only ring), fall back to the session ephemeral
    // key — the rendezvous relay requires AUTH to subscribe.
    const auth = opts.memberSigner ?? opts.auth ?? authKeyFor(local, campaignId) ?? ephemeralAuth();
    const fetchOpts = auth ? { auth } : undefined;
    const watermark = lastSeenAt(local.find((c) => c.id === campaignId));
    const filterOpts = watermark > 0
      ? { since: watermark, limit: opts.limit ?? 500 }
      : (opts.limit ? { limit: opts.limit } : {});
    let events = await client.fetch(filtersForCampaign(campaignId, known, filterOpts), fetchOpts);
    if (!known) {
      const camp = events.find((e) => e.kind === KIND_CAMPAIGN || e.kind === KIND_CAMPAIGN_LEGACY);
      if (camp) events = events.concat(await client.fetch(filtersForCampaign(campaignId, camp.pubkey, filterOpts), fetchOpts));
    }
    // V81: decrypt payloads BEFORE applyRelayEvents — the merge stays
    // synchronous and never sees ciphertext. Legacy plaintext passes through
    // unchanged. Encrypted-but-undecryptable events are dropped and counted.
    // Without the campaign key (read-only ring) nothing is attempted; the
    // encrypted events then fail decode as "undecodable", as before.
    // V81 (coordinator fix, live verification 2026-11-26): the decrypt key
    // must ALSO fall back to opts.auth when it is a campaign-key string.
    // On invite join the campaign is not local yet, so authKeyFor() is
    // null — but the link key arrived as opts.auth (app.js #c= handler)
    // and AUTH already uses it. Without this fallback the join fetch
    // returns ciphertext, decode fails "undecodable", and no new member
    // can ever join an encrypted ring. A memberSigner function is never
    // a decrypt key (guarded by the string + isValidCampaignKey check).
    const key = authKeyFor(local, campaignId)
      ?? (typeof opts.auth === "string" && isValidCampaignKey(opts.auth) ? opts.auth : null);
    let decryptFailed = 0;
    if (key) {
      const decrypted = [];
      for (const ev of events) {
        if (!isEncrypted(ev?.content)) { decrypted.push(ev); continue; }
        const plain = await maybeDecrypt(ev.content, key);
        if (plain === null) { decryptFailed++; continue; }
        decrypted.push({ ...ev, content: plain });
      }
      events = decrypted;
    }
    const merged = applyRelayEvents(local, events, { wantIds: [campaignId], ...opts });
    const maxCreatedAt = events.reduce((m, e) => (Number.isInteger(e?.created_at) ? Math.max(m, e.created_at) : m), 0);
    if (maxCreatedAt > 0) {
      const idx = merged.campaigns.findIndex((c) => c.id === campaignId);
      if (idx >= 0) merged.campaigns[idx] = stampWatermark(merged.campaigns[idx], maxCreatedAt);
    }
    return { ...merged, decryptFailed };
  } catch {
    return { campaigns: local, applied: 0, rejected: [], seenIds: [], decryptFailed: 0 };
  }
}

// ---------------------------------------------------------------------------
// V81 — debounced backup publish queue (module-level, per campaign).
// The rendezvous publish is immediate; the nos.lol backup is coalesced:
// many publishes inside one window become one flush. The timer is unref'd
// so it never holds a Node test process open. A flush that finds a relay
// unreachable re-queues the failed events instead of dropping them.
// ---------------------------------------------------------------------------
export const BACKUP_DEBOUNCE_MS = 30000;
const backupQueues = new Map(); // campaignId -> { events: Map(logicalKey -> ev), client, timer }

// V81 (coordinator merge fix): the queue key is the LOGICAL record, not the
// event id. Encryption (Track B) re-encrypts with a fresh random IV on every
// publish, so an identical re-publish signs a DIFFERENT event id — id-keyed
// coalescing never coalesced. Tags survive encryption, so the key is built
// from them: campaign doc by its `d` tag, kind 78 records by author +
// `cabal-post` + post/assist (an assist carries an `e` tag in the publish
// path; a record with no usable tag falls back to its event id — chattier,
// never wrong). Latest event per logical record wins: the rendezvous relay
// holds full history; the backup is a copy, and the newer record supersedes.
function backupQueueKey(ev) {
  const tagVal = (name) => ev.tags?.find((t) => t[0] === name)?.[1];
  if (ev.kind === KIND_CAMPAIGN || ev.kind === KIND_CAMPAIGN_LEGACY) {
    const d = tagVal("d");
    return d ? `doc:${d}` : `ev:${ev.id}`;
  }
  const post = tagVal("cabal-post");
  if (!post) return `ev:${ev.id}`;
  const isAssist = ev.tags?.some((t) => t[0] === "e");
  return `${isAssist ? "assist" : "post"}:${ev.pubkey}:${post}`;
}

function enqueueBackupPublishes(campaignId, events, backupClient) {
  let q = backupQueues.get(campaignId);
  if (!q) { q = { events: new Map(), client: null, timer: null }; backupQueues.set(campaignId, q); }
  if (backupClient) q.client = backupClient;
  for (const ev of events ?? []) if (ev?.id) q.events.set(backupQueueKey(ev), ev);
  if (q.timer) clearTimeout(q.timer);
  q.timer = setTimeout(() => {
    const c = backupQueues.get(campaignId)?.client;
    if (c) void flushBackupPublishes(c);
  }, BACKUP_DEBOUNCE_MS);
  q.timer.unref?.();
  return q.events.size;
}

/** Queued backup events across all campaigns (test hook + Sync-panel status). */
export function pendingBackupCount() {
  let n = 0;
  for (const q of backupQueues.values()) n += q.events.size;
  return n;
}

/**
 * Flush every queued backup event through `backupClient` (the nos.lol
 * client). Called from the explicit Sync action (coordinator wires the call
 * site) and by the debounce timer. Returns { flushed, results }.
 * Events no relay accepted are re-queued, not dropped. With no client,
 * returns { flushed: 0 } and keeps the queue.
 */
export async function flushBackupPublishes(backupClient, { auth } = {}) {
  if (!backupClient) return { flushed: 0, results: [] };
  const results = [];
  let flushed = 0;
  for (const [campaignId, q] of [...backupQueues.entries()]) {
    if (q.timer) { clearTimeout(q.timer); q.timer = null; }
    const evs = [...q.events.values()];
    q.events.clear();
    for (const ev of evs) {
      const relays = await backupClient.publish(ev, auth ? { auth } : {});
      results.push({ campaignId, id: ev.id, relays });
      if (Object.values(relays ?? {}).some((r) => r?.ok)) flushed++;
      else q.events.set(backupQueueKey(ev), ev); // unreachable — keep for the next flush
    }
    if (!q.events.size) backupQueues.delete(campaignId);
  }
  return { flushed, results };
}

/**
 * V81: encrypt an event template's content with the campaign key BEFORE
 * signing — the signature covers the ciphertext, and the relay sees only
 * ciphertext + pubkey + timestamp + kind + plaintext tags. Tags stay
 * plaintext (relays filter on them).
 */
async function encryptTemplate(template, key) {
  return { ...template, content: await encryptPayload(template.content, key) };
}

/**
 * Sign and publish a campaign + posts/assists. The campaign event is signed
 * with the campaign (group/admission) key. Posts/assists are signed with
 * the MEMBER key (`opts.memberKeypair`, { secret, pubkey }) whenever the
 * ring carries a membership doc (`memberPubkeys` non-empty) — a
 * campaign-key-signed post on such a ring is rejected by every client's
 * merge (applyRelayEvents), so signing with the campaign key there would
 * silently lose the post. Legacy rings (no memberPubkeys) still sign
 * everything with the campaign key, exactly as before. When the ring has a
 * membership doc and no memberKeypair is supplied, this throws — fail loud,
 * never publish a post no client will accept. `opts.campaignEventOnly`
 * publishes just the campaign event (join-time membership republish).
 * Throws when the campaign has no write key (e.g. read-only discovered ring).
 */
export async function publishCampaign(client, campaign, opts = {}) {
  if (!hasCampaignKey(campaign)) {
    throw new Error("Read-only ring — open the invite link from a member to publish.");
  }
  const { key, pubkey } = campaignKeypair(campaign);
  const handle = opts.handle ?? opts.me?.handle;
  const includeCampaign = opts.includeCampaignEvent !== false;
  const members = memberPubkeys(campaign);
  const memberKP = opts.memberKeypair ?? null;
  if (members.length > 0 && !memberKP) {
    throw new Error("Member key required to publish posts in this ring — open the invite link again to rejoin.");
  }
  // V81: posts/assists are member-signed on V81 rings (the membership doc
  // lists the author pubkeys); the campaign doc stays campaign-key signed.
  // On a legacy ring (no memberPubkeys) the campaign key signs everything,
  // even if a memberKeypair happens to be supplied — a member-signed post
  // on a legacy ring would be rejected by the legacy merge fallback.
  const postKey = members.length > 0 ? memberKP.secret : key;
  const out = [];
  if (includeCampaign) out.push(await signEvent(await encryptTemplate(campaignEvent(campaign), key), key));
  for (const p of campaign.posts ?? []) {
    if (opts.campaignEventOnly) break;
    let pev = p.nostr?.eventId;
    if (!handle || handleKey(p.author) === handleKey(handle)) {
      const e = await signEvent(await encryptTemplate(postEvent(campaign, p, { campaignPubkey: pubkey }), key), postKey);
      out.push(e);
      pev = e.id;
    }
    for (const a of p.assists ?? []) {
      if (!handle || handleKey(a.handle) === handleKey(handle)) {
        out.push(await signEvent(await encryptTemplate(encryptionEvent(campaign, p, a, { campaignPubkey: pubkey, postEventId: pev }), key), postKey));
      }
    }
  }
  const results = [];
  // V79: publish authenticates as the ring (NIP-42 AUTH) with the shared
  // campaign key — the same key that signs the events. V81: opts.memberSigner
  // (member-key signer function, wired by the coordinator) wins when
  // supplied; else a memberKeypair-derived signer; else the campaign key.
  // AUTH is the credential, not the event signature: the campaign event is
  // still campaign-key signed, posts/assists member-signed (above).
  const memberSigner = opts.memberSigner ?? (memberKP && members.length > 0 ? async (u, ch) => authEvent(u, ch, memberKP.secret) : null);
  const publishOpts = { auth: memberSigner ?? key };
  for (const ev of out) results.push({ id: ev.id, kind: ev.kind, relays: await client.publish(ev, publishOpts) });
  // V81 — backup publish to nos.lol (opts.backupClient, default 'debounced'):
  // the immediate publish above goes to the rendezvous relay(s) ONLY —
  // never a fan-out to N relays per event. The backup is debounced into a
  // per-campaign queue (coalesced by event id, 30s window) and flushed by
  // flushBackupPublishes(), called from the explicit Sync action; 'now'
  // bypasses the queue (explicit sync), 'never' skips the backup.
  // Additive: results.backup = { mode, queued|sent }.
  const backupMode = opts.backup ?? "debounced";
  if (backupMode === "now" && opts.backupClient) {
    const backupResults = [];
    for (const ev of out) backupResults.push({ id: ev.id, relays: await opts.backupClient.publish(ev, publishOpts) });
    results.backup = { mode: "now", sent: out.length, results: backupResults };
  } else if (backupMode === "debounced") {
    results.backup = { mode: "debounced", queued: enqueueBackupPublishes(campaign.id, out, opts.backupClient ?? null) };
  } else {
    results.backup = { mode: "never", queued: 0 };
  }
  // V76: stamp the local campaign with the relay-accepted campaign event so
  // the membership line stops saying "not published yet" and the share link
  // upgrades to the short naddr link. Stamped ONLY when at least one relay
  // accepted the campaign event — an all-unreachable publish stamps nothing.
  // Attached as `results.campaign` (undefined when nothing was accepted);
  // the array shape itself is unchanged.
  if (includeCampaign) {
    const accepted = Object.values(results[0]?.relays ?? {}).some((r) => r?.ok);
    results.campaign = accepted ? stampPublished(campaign, out[0]) : undefined;
  }
  return results;
}

/**
 * Publish a creator removal as a kind 30378 campaign event republish (§17c).
 * Uses the campaign's shared key, strips `key` from content, guarantees a
 * strictly newer `created_at` so every client adopts the updated `members`
 * and `removedMembers` without rotating the invite link.
 */
export async function publishRemoval(client, campaign, opts = {}) {
  if (!hasCampaignKey(campaign)) {
    throw new Error("Read-only ring — invite link key is required to publish a removal.");
  }
  if (opts.by && campaign.createdBy && handleKey(opts.by) !== handleKey(campaign.createdBy)) {
    throw new Error("Only the campaign creator can publish a removal.");
  }
  const { key } = campaignKeypair(campaign);
  const ev = await signEvent(await encryptTemplate(removalEvent(campaign, { createdAt: opts.createdAt }), key), key);
  const relays = await client.publish(ev, { auth: key });
  // V76: stamp the local campaign when a relay accepted the removal republish,
  // so the membership line and the next removal's strictly-newer created_at
  // both read the truth. Null when no relay accepted.
  const accepted = Object.values(relays ?? {}).some((r) => r?.ok);
  return { event: ev, id: ev.id, kind: ev.kind, relays, campaign: accepted ? stampPublished(campaign, ev) : null };
}

/**
 * V58: Publish a template adoption (or template list update) as a kind 30378
 * campaign event republish signed with the shared campaign keypair.
 * Strips `key` from content, guarantees a strictly newer `created_at`, and
 * emits one ["t", "cabal:format:<id>"] tag per running format.
 */
export async function publishAdoption(client, campaign, opts = {}) {
  if (!hasCampaignKey(campaign)) {
    throw new Error("Read-only ring — invite link key is required to publish a template update.");
  }
  const { key } = campaignKeypair(campaign);
  const ev = await signEvent(await encryptTemplate(adoptionEvent(campaign, { createdAt: opts.createdAt }), key), key);
  const relays = await client.publish(ev, { auth: key });
  // V76: same stamping rule as publishRemoval — stamp only on relay acceptance.
  const accepted = Object.values(relays ?? {}).some((r) => r?.ok);
  return { event: ev, id: ev.id, kind: ev.kind, relays, campaign: accepted ? stampPublished(campaign, ev) : null };
}

/**
 * V79b — true when `latest` holds covered content `published` did not send:
 * a post by `handle` (or any post when no handle filter) that is absent from
 * `published`, or a covered assist (same handle rule) on a post present in
 * both. Pure. Used by the Publish handler's re-publish pass: a post/assist
 * added while a publish awaited must go out too, not wait silently for the
 * next publish while the stamp claims the ring is synced.
 */
export function hasNewCoveredContent(latest, published, handle) {
  const covered = (c) => {
    const out = new Map();
    for (const p of c?.posts ?? []) {
      const postMine = !handle || handleKey(p.author) === handleKey(handle);
      const assists = new Set();
      for (const a of p.assists ?? []) {
        if (!handle || handleKey(a.handle) === handleKey(handle)) assists.add(handleKey(a.handle));
      }
      out.set(p.id, { postMine, assists });
    }
    return out;
  };
  const pub = covered(published);
  for (const [id, entry] of covered(latest)) {
    const prev = pub.get(id);
    if (entry.postMine && !prev) return true;
    if (!prev) continue;
    for (const h of entry.assists) if (!prev.assists.has(h)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// mount(rootEl, ctx) — the sync panel (relay status, relay list, publish
// state, membership state, one-line privacy statement).
// NO key UI, NO onboarding. Coordinator wires it into app.js/index.html.
// ctx: { storage?, client?, campaign?, getCampaigns?, me?, onMerged?, WebSocketImpl?,
//        memberSigner?, backupClient?, backupAuth?, adoptionNotice?, onRelaysChanged? }
// V81: memberSigner = (relayUrl, challenge) => signed kind 22242 event from
// the member key (coordinator wires it); backupClient = nos.lol client for
// the debounced backup; backupAuth = its AUTH credential (else memberSigner);
// adoptionNotice = one-shot "Added wss://… from this invite…" line from join.
// ---------------------------------------------------------------------------
export function mount(rootEl, ctx = {}) {
  const doc = rootEl.ownerDocument;
  let statusMap = {};
  let message = "";
  const el = (tag, props = {}, ...kids) => {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === "class") n.className = v; else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v); }
    for (const k of kids) n.append(k);
    return n;
  };
  // V81 — ONE persistent relay client per mount: created once, reused across
  // Fetch/Publish clicks, closed on destroy — never a fresh client per
  // click (one WebSocket upgrade per mount, not per op; see the request
  // budget in tasks/v81-relay-adoption.md). Invalidated only when the
  // relay list or the auth credential changes. No periodic timer, keep-alive
  // ping, or liveness probe anywhere in this module — grep confirms it.
  // ctx.memberSigner (member-key AUTH signer, wired by the coordinator)
  // wins over the campaign key when supplied; ctx.backupClient is the
  // nos.lol client for the debounced backup (flush on explicit Sync).
  let persistentClient = null;
  let persistentClientKey = null;
  let ownedClient = null;
  const clientFor = () => {
    if (ctx.client) return ctx.client;
    const { relays } = loadRelays(ctx.storage);
    // V79: the panel's client authenticates as the ring when the active
    // campaign holds its shared key (NIP-42 AUTH; the key is never shown).
    // Per-op auth in syncCampaign/publishCampaign covers clients the
    // coordinator injects via ctx.client, so this is belt-and-braces.
    const writable = activeCampaigns().find(hasCampaignKey);
    const key = `${relays.join(",")}|${ctx.memberSigner ? "member" : (writable?.key ?? "")}`;
    if (persistentClient && persistentClientKey === key) return persistentClient;
    if (ownedClient) { try { ownedClient.close(); } catch { /* ignore */ } }
    persistentClient = createRelayClient({ relays, auth: ctx.memberSigner ?? writable?.key ?? null, WebSocketImpl: ctx.WebSocketImpl, onStatus: (s) => { statusMap = s; render(); } });
    ownedClient = persistentClient;
    persistentClientKey = key;
    return persistentClient;
  };
  const activeCampaigns = () => {
    // V79b — NEVER read a mount-time snapshot. Every call re-reads fresh.
    // When the panel was mounted for one ring (ctx.campaign, the object
    // app.js resolved at route time), prefer the live store copy of that
    // ring: ctx.getCampaigns() re-reads localStorage on every access, while
    // the route-time object is never updated after the composer saves a
    // new post/assist — so a plain fresh activeCampaigns() that returned
    // [ctx.campaign] would STILL publish the stale snapshot. Only when the
    // store does not hold the ring (e.g. a static listed campaign) fall
    // back to the snapshot. Without ctx.campaign the panel covers the
    // whole live store list, as before.
    if (!ctx.campaign) return ctx.getCampaigns?.() ?? [];
    const fromStore = ctx.getCampaigns?.() ?? [];
    const fresh = fromStore.find((c) => c && c.id === ctx.campaign.id);
    return fresh ? [fresh] : [ctx.campaign];
  };
  // V79b — fresh copy of one ring by id, for the post-publish re-read.
  const freshCampaign = (id) => activeCampaigns().find((c) => c && c.id === id);

  function relaySection() {
    const { configured, relays } = loadRelays(ctx.storage);
    const s = relayStatus(configured, relays, statusMap);
    const STATUS_WORDS = { connected: "connected", connecting: "connecting\u2026", unreachable: "cannot connect" };
    const box = el("section", { class: "nostr-relays" }, el("h3", {}, "Relay"),
      el("p", {}, "Cabal syncs your rings through the Cabal Relay. It is a small server that runs on Cloudflare. It is on by default, so you do not need to set anything up."),
      el("p", { class: "privacy" }, PRIVACY_LINE),
      el("p", { class: `relay-${s.kind}` }, s.label));
    const ul = el("ul", {});
    for (const r of relays) ul.append(el("li", {}, `${relayLabel(r)}: ${STATUS_WORDS[statusMap[r]] ?? "not checked yet"} `, el("button", { type: "button", onclick: () => { const before = loadRelays(ctx.storage).relays; removeRelay(r, ctx.storage); ctx.onRelaysChanged?.(); render(); showToast(`Removed ${relayLabel(r)}.`, { doc: rootEl.ownerDocument, action: { label: "Undo", onAction: () => { saveRelays(before, ctx.storage); ctx.onRelaysChanged?.(); render(); } } }); } }, "Remove")));
    box.append(ul);
    if (!configured || !relays.length) box.append(el("button", { type: "button", onclick: () => { useDefaultRelays(ctx.storage); ctx.onRelaysChanged?.(); render(); } }, "Turn on the Cabal Relay"));
    const inp = el("input", { type: "text", placeholder: "wss://relay.example.com", "aria-label": "Relay address" });
    const err = el("p", { class: "warn" });
    const adv = el("details", { class: "nostr-advanced" }, el("summary", {}, "Other relays (advanced)"),
      el("p", { class: "muted" }, "The Cabal Relay uses Nostr, an open system that many relays share. You can add another Nostr relay as an extra copy. Most people do not need this. Everyone in a ring must use a relay in common, or they cannot see each other's posts."),
      el("p", { class: "muted" }, "Cabal also keeps a backup copy of each ring on nos.lol, a public Nostr relay. The backup is encrypted too."),
      inp, el("button", { type: "button", onclick: () => { const r = addRelay(inp.value, ctx.storage); if (!r.ok) err.textContent = r.error; else { ctx.onRelaysChanged?.(); render(); } } }, "Add relay"), err);
    box.append(adv);
    return box;
  }

  function membershipSection() {
    const camps = activeCampaigns();
    const box = el("section", { class: "nostr-membership" }, el("h3", {}, "Your rings"));
    if (!camps.length) {
      box.append(el("p", { class: "muted" }, "You have no rings yet."));
      return box;
    }
    const ul = el("ul", {});
    const myHandle = ctx.me?.handle;
    for (const c of camps) {
      const writable = hasCampaignKey(c);
      const removed = Array.isArray(c.removedMembers) ? c.removedMembers : [];
      const meRemoved = myHandle && removed.some((r) => handleKey(r.handle) === handleKey(myHandle));
      const access = meRemoved ? "You were removed. You can only read." : (writable ? "You can post." : "You can only read.");
      const pubState = c.nostr?.createdAt ? `Last upload: ${new Date(c.nostr.createdAt * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.` : "Not on the relay yet.";
      const memberHandles = (c.members ?? []).map((m) => m.handle || m.name).filter(Boolean).join(", ") || "none yet";
      const removedText = removed.length ? ` Removed: ${removed.map((r) => r.handle).join(", ")}.` : "";
      ul.append(el("li", {}, `${c.title || c.id}: ${access} ${pubState} Members: ${memberHandles}.${removedText}`));
    }
    box.append(ul);
    return box;
  }

  function actionSection() {
    const box = el("section", { class: "nostr-sync" }, el("h3", {}, "Sync now"),
      el("p", { class: "muted" }, "Cabal syncs by itself every 5 minutes while it is open. Use these buttons if you do not want to wait."));
    const { relays } = loadRelays(ctx.storage);
    // Render-time state only (button disabled-ness). The handlers below
    // must NOT close over this list: it is stale the moment the composer
    // saves a post/assist after the panel mounted (V79b).
    const camps = activeCampaigns();
    const canPublish = relays.length > 0 && camps.some(hasCampaignKey);
    box.append(el("button", { type: "button", ...(relays.length ? {} : { disabled: "" }), onclick: async () => {
      message = "Getting updates…"; render();
      const client = clientFor();
      try {
        // V79b: seed the merge base from a fresh read at click time, not
        // the mount-time list — a post added after mount must survive the
        // fetch+merge instead of being overwritten by a stale base.
        let list = activeCampaigns(); let n = 0;
        for (const c of list) { const r = await syncCampaign(client, list, c.id, undefined, ctx.memberSigner ? { memberSigner: ctx.memberSigner } : {}); list = r.campaigns; n += r.applied; }
        // V81: explicit Sync also flushes the debounced nos.lol backup.
        if (ctx.backupClient) await flushBackupPublishes(ctx.backupClient, ctx.backupAuth ? { auth: ctx.backupAuth } : (ctx.memberSigner ? { auth: ctx.memberSigner } : {}));
        ctx.onMerged?.(list);
        message = n ? `Done. ${n} update${n === 1 ? "" : "s"} added. Older data never replaces your newer changes.` : "Done. Nothing new.";
      } catch { message = "Cannot connect to the relay. Your rings still work in this browser. Try again later."; }
      render();
    } }, "Get updates"));
    box.append(el("button", { type: "button", ...(canPublish ? {} : { disabled: "" }), onclick: async () => {
      message = "Uploading…"; render();
      try {
        const handle = ctx.me?.handle;
        let ok = 0, total = 0;
        const stamped = [];
        // V79b: read the store fresh at click time — the mount-time list
        // is stale once the composer saves a post/assist.
        for (const c0 of activeCampaigns()) {
          if (!hasCampaignKey(c0)) continue;
          // V81: ensure this browser's member keypair is in the membership
          // doc and persisted locally BEFORE any member-signed post goes
          // out — a post from a pubkey the doc doesn't list is rejected by
          // every client's merge. Persist via onMerged (the page re-renders
          // with { sync: false }, so the panel itself is untouched); the
          // pass loop below then reads the updated doc from the store.
          // Without onMerged the doc upgrade is lost locally (the publish
          // still succeeds — it falls back to legacy campaign-key signing
          // and the next fetch-merge adopts the relay's doc).
          const ensured0 = ensureMemberInDoc(c0, ctx.storage);
          if (ensured0.added) ctx.onMerged?.([ensured0.campaign]);
          let publishedSnap = c0;
          let acceptedStamp = null;
          // A post/assist added while this publish awaits must not be
          // silently dropped either: re-read fresh after each pass and,
          // while the fresh copy holds covered content the pass just
          // published did not send, publish again from the fresh copy.
          // Bounded to 3 passes — after the last pass the stamp is applied
          // to the freshest copy, so anything added later still survives
          // locally (never overwritten by a stale stamped copy) and goes
          // out on the next publish. An accepted stamp from an earlier
          // pass is kept even if a later re-publish pass finds no relay.
          for (let pass = 0; pass < 3; pass++) {
            const snap = freshCampaign(publishedSnap.id) ?? publishedSnap;
            const res = await publishCampaign(clientFor(), snap, { handle, memberSigner: ctx.memberSigner, memberKeypair: ensured0.memberKeypair, backupClient: ctx.backupClient });
            for (const r of res) {
              for (const x of Object.values(r.relays)) { total++; if (x.ok) ok++; }
            }
            if (!res.campaign) break;
            acceptedStamp = res.campaign;
            publishedSnap = snap;
            const latest = freshCampaign(snap.id);
            if (!latest || !hasNewCoveredContent(latest, snap, handle)) break;
          }
          // V79b: stamp the FRESHEST copy with the accepted campaign
          // event, never the snapshot that was published minutes ago —
          // stamping the stale copy and merging it by id would overwrite
          // the store with the pre-post version and wipe the new post
          // locally (the V79 verifier repro).
          if (acceptedStamp?.nostr) {
            const latest = freshCampaign(publishedSnap.id) ?? publishedSnap;
            const n = acceptedStamp.nostr;
            stamped.push(stampPublished(latest, { id: n.eventId, pubkey: n.pubkey, created_at: n.createdAt }));
          } else if (acceptedStamp) {
            stamped.push(acceptedStamp);
          }
        }
        if (stamped.length) ctx.onMerged?.(stamped);
        message = ok ? `Uploaded. ${ok} of ${total} relay${total === 1 ? "" : "s"} accepted it. The ring is encrypted. You cannot fully delete it from a relay.` : "No relay accepted the upload. Try again later.";
      } catch (e) { message = String(e?.message ?? "The upload failed. Try again later."); }
      render();
    } }, "Upload my ring"));
    box.append(el("p", { class: message.endsWith("…") ? "muted is-working" : "muted", role: "status" }, message));
    return box;
  }

  function render() {
    // V76: surface the nudge for a writable ring that has never been published,
    // so sync is discoverable the moment the panel opens instead of hiding
    // behind the collapsed "Advanced" shell.
    const nudge = syncNudgeFor(ctx.campaign ?? activeCampaigns()[0], loadRelays(ctx.storage));
    const panel = el("div", { class: "nostr-panel" });
    if (nudge) panel.append(el("p", { class: "sync-nudge", role: "status" }, nudge.text));
    // V81: one-shot adoption notice, threaded by the coordinator from the
    // #c= join handler via ctx.adoptionNotice ("Added wss://… from this
    // invite — remove it anytime in Relays."). Shown for this mount's
    // lifetime; a fresh mount without it shows nothing.
    if (ctx.adoptionNotice) panel.append(el("p", { class: "sync-notice", role: "status" }, ctx.adoptionNotice));
    panel.append(relaySection(), membershipSection(), actionSection());
    rootEl.replaceChildren(panel);
  }
  render();
  return { render, destroy() { if (ownedClient) { try { ownedClient.close(); } catch { /* ignore */ } ownedClient = null; persistentClient = null; } rootEl.replaceChildren(); } };
}
