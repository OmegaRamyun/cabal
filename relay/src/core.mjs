// V80c — Cabal relay core: the pure logic of a Cabal-only Nostr relay.
// No Cloudflare APIs here, so `node --test` covers it (tests/v80-relay.test.mjs).
// The Worker + Durable Object glue lives in worker.mjs / relay-do.mjs.
//
// Policy: this relay stores Cabal's own events and nothing else:
//   - kind 30078 (campaign doc, parameterised-replaceable by d = "cabal:<id>")
//   - kind 78    (posts / assists, NIP-78 app records)
//   - kind 22242 (NIP-42 AUTH, never stored)
// Every stored event carries ["t","cabal"]. Writes need NIP-42 AUTH as the
// event's own pubkey (the ring's shared campaign key). Reads are open: ring
// content is encrypted (V80d) and popularity counts need the public tags.

import { sha256, bytesToHex, verify } from "../../src/nostr-schnorr.mjs";

export const KIND_CAMPAIGN = 30078;
export const KIND_APP_RECORD = 78;
export const KIND_AUTH = 22242;
export const STORED_KINDS = new Set([KIND_CAMPAIGN, KIND_APP_RECORD]);

export const LIMITS = Object.freeze({
  maxMessageBytes: 131072,
  maxContentLength: 65536,
  maxTags: 64,
  maxTagValueLength: 512,
  maxSubscriptions: 20,
  maxFilters: 10,
  maxLimit: 1000,
  defaultLimit: 500,
  maxFutureSeconds: 600,      // created_at may be at most 10 min ahead
  authWindowSeconds: 600,     // AUTH events within ±10 min
  eventsPerMinute: 60,        // per connection
  maxFilterValues: 100,       // ids / authors / tag values per filter field
});

export const INFO = Object.freeze({
  name: "Cabal relay",
  description: "Relay for Cabal rings (indie game dev mutual-aid promotion). Stores Cabal events only: kinds 30078 and 78 tagged t=cabal. Ring content is encrypted by the app.",
  software: "https://github.com/OmegaRamyun/cabal/tree/main/relay",
  version: "0.1.0",
  supported_nips: [1, 11, 12, 16, 20, 33, 42],
  limitation: {
    max_message_length: LIMITS.maxMessageBytes,
    max_content_length: LIMITS.maxContentLength,
    max_event_tags: LIMITS.maxTags,
    max_subscriptions: LIMITS.maxSubscriptions,
    max_filters: LIMITS.maxFilters,
    max_limit: LIMITS.maxLimit,
    auth_required: false,
    restricted_writes: true,
    payment_required: false,
  },
});

const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;

export async function eventId(ev) {
  return bytesToHex(await sha256(JSON.stringify([0, ev.pubkey, ev.created_at, ev.kind, ev.tags, ev.content])));
}

/** Shape check only (no crypto). Returns a NIP-01 "invalid: …" reason or null. */
export function shapeError(ev) {
  if (!ev || typeof ev !== "object" || Array.isArray(ev)) return "invalid: not an event object";
  if (!HEX64.test(ev.id ?? "")) return "invalid: bad id";
  if (!HEX64.test(ev.pubkey ?? "")) return "invalid: bad pubkey";
  if (!HEX128.test(ev.sig ?? "")) return "invalid: bad sig";
  if (!Number.isInteger(ev.created_at) || ev.created_at < 0) return "invalid: bad created_at";
  if (!Number.isInteger(ev.kind) || ev.kind < 0) return "invalid: bad kind";
  if (typeof ev.content !== "string") return "invalid: content must be a string";
  if (!Array.isArray(ev.tags) || !ev.tags.every((t) => Array.isArray(t) && t.length >= 1 && t.every((x) => typeof x === "string"))) return "invalid: bad tags";
  return null;
}

/** Full crypto check: id matches the serialisation and the BIP-340 signature verifies. */
export async function verifySig(ev) {
  try {
    if ((await eventId(ev)) !== ev.id) return false;
    return await verify(ev.sig, ev.id, ev.pubkey);
  } catch {
    return false;
  }
}

export const tagValue = (ev, name) => ev.tags.find((t) => t[0] === name)?.[1];

/** Cabal write policy. Returns a NIP-01 reason ("blocked: …" / "invalid: …") or null when the event may be stored. */
export function policyError(ev, nowSec) {
  const shape = shapeError(ev);
  if (shape) return shape;
  if (!STORED_KINDS.has(ev.kind)) return "blocked: this relay only stores Cabal events (kinds 30078 and 78)";
  if (!ev.tags.some((t) => t[0] === "t" && t[1] === "cabal")) return "blocked: Cabal events must carry the t=cabal tag";
  if (ev.content.length > LIMITS.maxContentLength) return "invalid: content too long";
  if (ev.tags.length > LIMITS.maxTags) return "invalid: too many tags";
  if (ev.tags.some((t) => t.some((x) => x.length > LIMITS.maxTagValueLength))) return "invalid: tag value too long";
  if (ev.created_at > nowSec + LIMITS.maxFutureSeconds) return "invalid: created_at is in the future";
  if (ev.kind === KIND_CAMPAIGN) {
    const d = tagValue(ev, "d");
    if (!d || !d.startsWith("cabal:")) return "blocked: campaign docs need d=cabal:<id>";
  }
  return null;
}

/** Validate a NIP-42 AUTH event against this connection's challenge and the relay host. Returns a reason or null. */
export async function authError(ev, { challenge, host, nowSec }) {
  const shape = shapeError(ev);
  if (shape) return shape;
  if (ev.kind !== KIND_AUTH) return "invalid: AUTH needs kind 22242";
  if (tagValue(ev, "challenge") !== challenge) return "invalid: wrong challenge";
  const relay = tagValue(ev, "relay");
  let relayHost = "";
  try { relayHost = new URL(relay).host; } catch { return "invalid: bad relay tag"; }
  if (host && relayHost !== host) return "invalid: relay tag is for another relay";
  if (Math.abs(ev.created_at - nowSec) > LIMITS.authWindowSeconds) return "invalid: AUTH event is too old or too far ahead";
  if (!(await verifySig(ev))) return "invalid: bad signature";
  return null;
}

const SINGLE_LETTER_TAG = /^#[a-zA-Z]$/;

/** Clean a client filter: keep known fields, cap list sizes and limit. Returns null for a filter that can't match anything sane. */
export function cleanFilter(f) {
  if (!f || typeof f !== "object" || Array.isArray(f)) return null;
  const out = {};
  const list = (v, re) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === "string" && (!re || re.test(x))))].slice(0, LIMITS.maxFilterValues) : null);
  if (f.ids !== undefined) { out.ids = list(f.ids, HEX64); if (!out.ids) return null; }
  if (f.authors !== undefined) { out.authors = list(f.authors, HEX64); if (!out.authors) return null; }
  if (f.kinds !== undefined) {
    if (!Array.isArray(f.kinds)) return null;
    out.kinds = [...new Set(f.kinds.filter((k) => Number.isInteger(k) && k >= 0))].slice(0, 20);
  }
  for (const [k, v] of Object.entries(f)) {
    if (SINGLE_LETTER_TAG.test(k)) { const vals = list(v); if (!vals) return null; out[k] = vals; }
  }
  if (Number.isInteger(f.since)) out.since = f.since;
  if (Number.isInteger(f.until)) out.until = f.until;
  out.limit = Math.min(LIMITS.maxLimit, Number.isInteger(f.limit) && f.limit >= 0 ? f.limit : LIMITS.defaultLimit);
  return out;
}

/** Does a stored event match a (cleaned) filter? Used for live broadcast to open subscriptions. */
export function matchFilter(ev, f) {
  if (f.ids && !f.ids.includes(ev.id)) return false;
  if (f.authors && !f.authors.includes(ev.pubkey)) return false;
  if (f.kinds && !f.kinds.includes(ev.kind)) return false;
  if (f.since !== undefined && ev.created_at < f.since) return false;
  if (f.until !== undefined && ev.created_at > f.until) return false;
  for (const [k, vals] of Object.entries(f)) {
    if (!SINGLE_LETTER_TAG.test(k)) continue;
    const name = k.slice(1);
    if (!ev.tags.some((t) => t[0] === name && vals.includes(t[1]))) return false;
  }
  return true;
}

/** SQLite query for a cleaned filter over the `events` / `tags` tables (see relay-do.mjs schema). */
export function buildQuery(f) {
  const where = [];
  const params = [];
  const inList = (col, vals) => { where.push(`${col} IN (${vals.map(() => "?").join(",")})`); params.push(...vals); };
  if (f.ids) { if (!f.ids.length) return null; inList("e.id", f.ids); }
  if (f.authors) { if (!f.authors.length) return null; inList("e.pubkey", f.authors); }
  if (f.kinds) { if (!f.kinds.length) return null; inList("e.kind", f.kinds); }
  if (f.since !== undefined) { where.push("e.created_at >= ?"); params.push(f.since); }
  if (f.until !== undefined) { where.push("e.created_at <= ?"); params.push(f.until); }
  for (const [k, vals] of Object.entries(f)) {
    if (!SINGLE_LETTER_TAG.test(k)) continue;
    if (!vals.length) return null;
    where.push(`EXISTS (SELECT 1 FROM tags t WHERE t.event_id = e.id AND t.name = ? AND t.value IN (${vals.map(() => "?").join(",")}))`);
    params.push(k.slice(1), ...vals);
  }
  const sql = `SELECT e.raw FROM events e${where.length ? " WHERE " + where.join(" AND ") : ""} ORDER BY e.created_at DESC, e.id ASC LIMIT ?`;
  params.push(f.limit);
  return { sql, params };
}

/** Tag rows to index for an event (single-letter tag names only, first value). */
export function indexTags(ev) {
  return ev.tags.filter((t) => /^[a-zA-Z]$/.test(t[0]) && typeof t[1] === "string").map((t) => [t[0], t[1]]);
}

/**
 * Parameterised-replaceable rule for kind 30078: keep only the newest per
 * (pubkey, d). `existing` is the stored { id, created_at } or null.
 * Returns "replace", "insert", or "stale".
 */
export function replaceDecision(ev, existing) {
  if (ev.kind !== KIND_CAMPAIGN || !existing) return "insert";
  if (ev.created_at > existing.created_at) return "replace";
  if (ev.created_at === existing.created_at && ev.id < existing.id) return "replace";
  return "stale";
}

/** Fixed-window rate limiter state for one connection. Returns [allowed, nextState]. */
export function rateCheck(state, nowSec, perMinute = LIMITS.eventsPerMinute) {
  const win = Math.floor(nowSec / 60);
  const s = state && state.win === win ? state : { win, n: 0 };
  if (s.n >= perMinute) return [false, s];
  return [true, { win, n: s.n + 1 }];
}
