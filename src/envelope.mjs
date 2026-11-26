// V81 — AES-GCM payload envelope for Nostr events.
// Design authority: research_notes/cabal-serverless-auth-protocols-20261126-1948/report.md
// §(a) + ranked recommendation #1: symmetric AES-GCM derived from the campaign
// secret — the relay then sees ciphertext, pubkeys, timestamps, and kind only
// (plus the plaintext tags it filters on). Pure, no DOM, dependency-free
// (WebCrypto only; works in Node 24 tests via globalThis.crypto.subtle).
// Adds ZERO network requests: encryption/decryption is local only.
//
// Callers: publishCampaign / publishRemoval / publishAdoption encrypt each
// event's `content` BEFORE signing (the signature covers the ciphertext);
// syncCampaign runs `maybeDecrypt` on fetched events BEFORE applyRelayEvents
// (applyRelayEvents stays synchronous and never sees ciphertext).
// Tags stay plaintext — relays filter on them, and the `d`/`a`/`t`/
// `cabal-post` tags carry no payload data.

export const ENCRYPTED_PREFIX = "cabal-enc:v1:";

// ---------------------------------------------------------------------------
// Portable base64 over Uint8Array (no Buffer; no bare btoa on binary strings
// without chunking — String.fromCharCode.apply caps out on large arrays).
// ---------------------------------------------------------------------------
const B64_CHUNK = 0x8000;

export function base64Encode(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += B64_CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + B64_CHUNK));
  }
  return btoa(bin);
}

export function base64Decode(s) {
  if (typeof s !== "string") throw new TypeError("base64Decode needs a string");
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function hexToBytes(hex) {
  if (typeof hex !== "string" || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** True when `content` is a V81 encrypted envelope (prefix check only). */
export function isEncrypted(content) {
  return typeof content === "string" && content.startsWith(ENCRYPTED_PREFIX);
}

/**
 * Derive the AES-GCM 256 key from the campaign secret: SHA-256 of the 32
 * campaign-key bytes, imported as AES-GCM. No PBKDF2 — the campaign secret
 * is already 256-bit random. Throws TypeError on a malformed key.
 */
export async function deriveKey(campaignKeyHex) {
  const secret = hexToBytes(campaignKeyHex);
  if (!secret || secret.length !== 32) throw new TypeError("deriveKey needs a 64-hex-char campaign key");
  const digest = await globalThis.crypto.subtle.digest("SHA-256", secret);
  return globalThis.crypto.subtle.importKey("raw", digest, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/**
 * Encrypt `plaintext` under the campaign key.
 * Returns `prefix + base64(iv || ciphertext)`, 12-byte random IV per
 * encryption (fresh IV every call, so identical payloads differ on the wire).
 */
export async function encryptPayload(plaintext, campaignKeyHex) {
  const key = await deriveKey(campaignKeyHex);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(plaintext);
  const ct = await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data);
  const packed = new Uint8Array(12 + ct.byteLength);
  packed.set(iv, 0);
  packed.set(new Uint8Array(ct), 12);
  return ENCRYPTED_PREFIX + base64Encode(packed);
}

/**
 * Decrypt an encrypted envelope under the campaign key.
 * Returns the plaintext string, or `null` on ANY failure (bad key, tampered
 * data, malformed envelope, non-envelope input). Never throws.
 */
export async function decryptPayload(content, campaignKeyHex) {
  try {
    if (!isEncrypted(content)) return null;
    const packed = base64Decode(content.slice(ENCRYPTED_PREFIX.length));
    // 12-byte IV + at least the 16-byte GCM auth tag.
    if (packed.length < 12 + 16) return null;
    const iv = packed.slice(0, 12);
    const ct = packed.slice(12);
    const key = await deriveKey(campaignKeyHex);
    const pt = await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

/**
 * The function callers should use on fetched content: returns plaintext for
 * BOTH encrypted AND legacy plaintext content (legacy passes through
 * unchanged); `null` ONLY when the content IS encrypted but decryption
 * fails. Use `decryptPayload` directly only when the caller already knows
 * the content is an envelope and wants a strict null-on-anything-else.
 */
export async function maybeDecrypt(content, campaignKeyHex) {
  if (!isEncrypted(content)) return content;
  return decryptPayload(content, campaignKeyHex);
}
