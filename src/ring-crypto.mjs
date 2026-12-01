// V80d — Encrypted ring content (spec: tasks/V80-design-relays-encryption-ai.md §3).
// Pure WebCrypto, no dependencies. Only an event's `content` is encrypted;
// tags (d, t cabal, t cabal:format:<id>, a, e, cabal-post) stay public so
// relays can index them and template popularity keeps counting.
//
// Key: HKDF-SHA256(campaign secret key, salt "cabal", info
// "cabal-ring-content-v1") -> AES-256-GCM. Every ring member already holds
// the campaign secret (invite link fragment, never published), so every
// member can read; relays and outsiders see only ciphertext.
//
// Wire format: content = "cabal1:" + base64url(iv[12] || ciphertext+tag).
// Anything not starting with the prefix is legacy plaintext JSON.

export const ENC_PREFIX = "cabal1:";
const SALT = new TextEncoder().encode("cabal");
const INFO = new TextEncoder().encode("cabal-ring-content-v1");

export const isEncryptedContent = (content) => typeof content === "string" && content.startsWith(ENC_PREFIX);

const subtle = () => {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error("This browser has no WebCrypto (crypto.subtle), so encrypted rings can't be read here.");
  return s;
};

function hexToBytes(hex) {
  if (typeof hex !== "string" || !/^[0-9a-f]{64}$/i.test(hex)) throw new Error("ring key must be 64 hex characters");
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function b64urlEncode(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(str) {
  const s = str.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(s + "=".repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// One derived key per campaign secret, cached for the page's life.
const keyCache = new Map();
export function ringKey(secretHex) {
  const k = String(secretHex).toLowerCase();
  if (!keyCache.has(k)) {
    const p = (async () => {
      const base = await subtle().importKey("raw", hexToBytes(k), "HKDF", false, ["deriveKey"]);
      return subtle().deriveKey({ name: "HKDF", hash: "SHA-256", salt: SALT, info: INFO }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    })();
    p.catch(() => keyCache.delete(k));
    keyCache.set(k, p);
  }
  return keyCache.get(k);
}

/** Encrypt a plaintext string (an event's JSON content). `iv` is for tests only. */
export async function encryptContent(plaintext, secretHex, { iv } = {}) {
  const key = await ringKey(secretHex);
  const nonce = iv ?? globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: nonce }, key, new TextEncoder().encode(String(plaintext))));
  const out = new Uint8Array(nonce.length + ct.length);
  out.set(nonce, 0);
  out.set(ct, nonce.length);
  return ENC_PREFIX + b64urlEncode(out);
}

/** Decrypt "cabal1:…" content. Throws on a wrong key or tampered data. Plaintext content is returned as-is. */
export async function decryptContent(content, secretHex) {
  if (!isEncryptedContent(content)) return content;
  const raw = b64urlDecode(content.slice(ENC_PREFIX.length));
  if (raw.length < 12 + 16) throw new Error("encrypted content is too short");
  const key = await ringKey(secretHex);
  const pt = await subtle().decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, key, raw.slice(12));
  return new TextDecoder().decode(pt);
}

/**
 * Open a batch of relay events for one ring: encrypted events come back with
 * plaintext content (same id/sig; signatures were already checked on the
 * ciphertext when the relay client received them). Events that can't be
 * decrypted (no key, wrong key, tampered) are dropped with a console.warn.
 * Plaintext events pass through untouched.
 */
export async function openEvents(events, secretHex) {
  const out = [];
  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev || !isEncryptedContent(ev.content)) { out.push(ev); continue; }
    if (!secretHex) continue; // read-only ring: encrypted activity isn't readable without the invite key
    try {
      out.push({ ...ev, content: await decryptContent(ev.content, secretHex) });
    } catch {
      console.warn("cabal: skipped an encrypted ring event that could not be decrypted");
    }
  }
  return out;
}
