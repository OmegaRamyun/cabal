# V81 Track B — AES-GCM payload encryption

- **Status:** done (branch `task/V81-encryption`, from main `c7ffc65`)
- **Scope:** NEW `src/envelope.mjs` + publish/sync section of `src/nostr.mjs`
  only (`publishCampaign`, `publishRemoval`, `publishAdoption`,
  `syncCampaign`) + `tests/v81-encryption.test.mjs`. No `app.js`,
  `index.html`, `style.css`, `tasks/INDEX.md`, `version.json`, kind
  constants, `decodeEvent`, `applyRelayEvents`, or membership logic.
- **Design authority:**
  `~/workspace/research_notes/cabal-serverless-auth-protocols-20261126-1948/report.md`
  §(a) + ranked recommendation #1 (symmetric AES-GCM derived from the
  campaign secret).

## What changed

- `src/envelope.mjs` (new, pure, WebCrypto only): `ENCRYPTED_PREFIX =
  "cabal-enc:v1:"`; `deriveKey` = SHA-256 of the 32 campaign-key bytes,
  imported as AES-GCM 256 (no PBKDF2 — the secret is already 256-bit
  random); `encryptPayload` = `prefix + base64(iv || ciphertext)`, fresh
  12-byte random IV per encryption; `decryptPayload` returns `null` on
  any failure; `maybeDecrypt` is the caller-facing entry (legacy plaintext
  passes through unchanged, `null` only for encrypted-but-undecryptable).
  Base64 helpers are portable Uint8Array encode/decode (no `Buffer`).
- Publish path encrypts each event's `content` BEFORE signing (signature
  covers the ciphertext). Tags stay plaintext — relays filter on them.
- Sync path decrypts each fetched event's content when prefixed and the
  campaign key is present, BEFORE `applyRelayEvents` (which stays
  synchronous and never sees ciphertext). Legacy plaintext passes through.
  Encrypted-but-undecryptable events are dropped and counted: the result
  is the `applyRelayEvents` result PLUS an additive `decryptFailed: n`
  (0 on the relay-error fallback path too). A read-only ring (no key)
  attempts no decryption; encrypted events then fail decode as
  "undecodable", as before.
- **Volume constraint (Cade, 2026-11-26 ~14:02): encryption adds ZERO
  network requests** — all crypto is local; no extra fetch/publish.

## Relay-visible fields after this change

Ciphertext (`content`) + author pubkey + `created_at` timestamp + kind +
plaintext tags (`d`, `a`, `t`, `cabal-post`, `e`, `cabal:format:*`). The
tags still reveal the ring id, the post ids, and which formats the ring
runs — content (game, titles, member handles, post text/URLs, assist
notes) is ciphertext only.

## PRIVACY_LINE copy change needed (coordinator — NOT changed here)

Current (`src/nostr.mjs:55`): "Anything on a public relay is public, and
it can't be reliably deleted."

Suggested: "Ring contents are encrypted — a public relay sees only
ciphertext, your ring's public key, timestamps, and tags. Anything
published still can't be reliably deleted."

## Tests

`tests/v81-encryption.test.mjs` (7 tests): round-trip + fresh IV +
deriveKey determinism; wrong-key / tampered / truncated / malformed
envelope → null; `maybeDecrypt` legacy pass-through; `publishCampaign`
emits prefixed ciphertext with plaintext tags and verifying signatures;
`publishRemoval`/`publishAdoption` emit prefixed ciphertext;
`syncCampaign` decrypts before merge (encrypted post lands, legacy post
lands, undecryptable post dropped, `decryptFailed: 1`); all-legacy fetch
reports `decryptFailed: 0`.

Test adaptations (test-only, required by the contract change — published
events are now ciphertext, so tests that decoded a published event
directly had to decrypt first, exactly as `syncCampaign` does):
`tests/v58-multi-template-model.test.mjs` (peer decrypts the adoption
event before `applyRelayEvents`) and
`tests/v79b-publish-stale-snapshot.test.mjs` (3 publish tests decrypt
`client.published` via a `decryptedPublished` helper before
`decodeEvent`/`JSON.parse`). No assertions were weakened; no src files
outside the brief's scope were touched.

Full suite: `npm test` — 669 tests, 668 pass, 1 fail = the known v38
flake (`tests/v38-sustained-model.test.mjs:268`,
"latestPost / latestActivity / postAssists"), verified failing on
pristine main too (25/26 in that file) — named, not chased.
