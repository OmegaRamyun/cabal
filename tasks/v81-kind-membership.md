# V81 Track A — Dedicated kind + per-member keys + membership doc

Date: 2026-11-26. Cade's order (~14:00 CST): "Sure. Fix."
Round brief: `~/workspace/cabal-bench/nostr-fixed-v81-brief-2026-11-26.md`.
Track brief: `~/workspace/cabal-bench/v81-track-a-kind-membership.md`.
Design authority: `~/workspace/research_notes/cabal-serverless-auth-protocols-20261126-1948/report.md` §(a) + ranked recommendation #1.
Branch: `task/V81-kind-membership` (from main c7ffc65, v0.2.48).
Status: implemented, `npm test` green except the known v38 flake (see below). NOT merged — coordinator merges.

## Kind choice: 30378 (not 30078, not 31378)

`KIND_CAMPAIGN` moves 30078 → **30378**. NIP-78 (amended 2026-09-03, PR #2458)
says 30078 is "not meant to be used as a generic interchange format" and apps
needing interoperability "should use dedicated kinds instead". 30378 is in the
addressable range 30000–39999 (newest per author+kind+d-tag, naddr-addressable).
Verified unassigned 2026-11-26: the public addressable-kind registries list
30315 then 30382 with no 30378 between them, and an exact `"30378"` web search
returns no Nostr use. Caveat: there is no single central kind registry, so this
is a best-effort check against the NIP-51/NIP-78 lists and the two public kind
registries — if a collision is ever found, the fallback is **31378** (also
documented in the code comment at `src/nostr.mjs:20-33`).
`KIND_CAMPAIGN_LEGACY = 30078` is decode-only. Publish ONLY 30378; decode 30078
campaign events AND kind 1 post/assist events for back-compat reads.

## What changed

- `src/nostr.mjs` (kind constants, `campaignEvent` / `removalEvent` /
  `adoptionEvent` docs, `campaignAddress` via the constant, `decodeEvent`,
  `filtersForCampaign`, `applyRelayEvents` authority + membership adoption):
  - `decodeEvent` accepts campaign events of kind 30378 OR 30078, and `a`
    tags addressed to either kind (`30378:<pubkey>:cabal:<id>` or legacy
    `30078:<pubkey>:cabal:<id>`).
  - `filtersForCampaign` queries kinds `[30378, 30078]` for the campaign doc
    (a legacy ring's doc is kind 30078 — querying only 30378 would strand
    legacy rings). No since/limit opts added (Track C owns those).
  - `applyRelayEvents` adopts `memberPubkeys` from a newer campaign event
    (validated 64-hex, deduped, capped at 50 via `memberPubkeys()`); only
    when the field is present — an older doc without it leaves the local
    list untouched. Post/assist authority: accepted when `ev.pubkey` is in
    the campaign's current `memberPubkeys` (and the `a` tag still addresses
    this campaign's key). LEGACY FALLBACK: a campaign with NO `memberPubkeys`
    accepts campaign-key-signed posts/assists exactly as before. Campaign
    events still must be signed by the campaign key (`sameAuthority`,
    unchanged). Revocation is forward-looking: past writes stay.
  - `campaignEvent` content carries `memberPubkeys` — `stripLocal` strips
    only `nostr`/`key`, verified by test.
- NEW `src/membership.mjs` — pure, no DOM, dependency-free except
  `./nostr-schnorr.mjs`. Storage key `cabal.v2.memberKeys` (JSON map
  campaignId → member secret hex, localStorage; same risk profile as the
  campaign key already stored there). Exports:
  - `ensureMemberKeypair(storage, campaignId)` → `{ secret, pubkey }`
  - `loadMemberKeypair(storage, campaignId)` → `{ secret, pubkey } | null`
  - `memberPubkeys(campaign)` → validated, deduped 64-hex pubkey array, capped at 50 (empty when absent)
  - `withMemberPubkey(campaign, pubkey)` — pure clone with pubkey added (invalid pubkey / past-50-cap / duplicate = unchanged clone, never throws)
  - `removeMemberPubkey(campaign, pubkey)` — pure clone with it removed
  - `isMemberPubkey(campaign, pubkey)` → boolean
  - Constants: `MEMBER_KEYS_STORAGE_KEY = "cabal.v2.memberKeys"`, `MAX_MEMBER_PUBKEYS = 50`
- `src/popularity.mjs` — comment only (kind 30378; it imports `KIND_CAMPAIGN`,
  so counting follows automatically — verified: no code change needed).
- Tests: NEW `tests/v81-kind-membership.test.mjs` (10 tests). Updated stale
  kind pins in `tests/v41-nostr-sync.test.mjs`, `tests/v43-nostr-removal.test.mjs`,
  `tests/v46-popularity.test.mjs`, `tests/v79-nostr-auth-kind-migration.test.mjs`,
  `tests/v79b-publish-stale-snapshot.test.mjs` (published-kind assertions
  30078 → 30378). Deliberately KEPT at 30078: the v41:188 forged campaign-event
  fixture (now also exercises legacy decode) and the v79 legacy kind-1
  fixtures with `30078:` a-tags (decode must accept them).

## Join ordering (for the coordinator's app.js wiring — document, do not implement here)

1. Generate member keypair (`ensureMemberKeypair`)
2. Add pubkey to the doc (`withMemberPubkey`)
3. Republish the campaign event, campaign-key signed
4. Then post.

A member's FIRST post before their pubkey is in the membership doc would be
rejected by every client. Same sequence is in the `src/membership.mjs`
module comment.

## Grep proof (no kind 30078 / kind 1 event is constructed)

`grep -rn "30078" src/` hits only: the kind-choice comment, the
`KIND_CAMPAIGN_LEGACY = 30078` constant, the `decodeEvent` `a`-tag regex
(`/^(?:30378|30078):.../`), and comments. No `kind: KIND_CAMPAIGN_LEGACY`
or `kind: 30078` construction anywhere in `src/`. (`src/campaign-formats.mjs:397`
still has a pre-existing comment mentioning kind-30078 — comment only,
outside this track's file list, left untouched.)

## Volume constraint

This track adds ZERO new network calls. Membership doc + keys are cached
locally and fetched once (the doc rides inside the campaign event the client
already fetches).

## Tests

`npm test` in the worktree: 672 tests, 671 pass, 1 fail = the known v38
flake (`tests/v38-sustained-model.test.mjs:268`). Named, not chased.
New file `tests/v81-kind-membership.test.mjs`: 10/10 pass.

## Open questions (for the coordinator / Track C)

1. **Post filter `authors` vs member keys.** `filtersForCampaign`'s posts
   filter still uses `authors: [campaign pubkey]`, but member-signed posts
   are authored by member keys, not the campaign key — so a member's post
   would not match that filter on fetch. The campaign doc carries the posts,
   so rings are not stranded, but direct post fetch misses member writes.
   Track C / coordinator must decide: drop `authors` from the posts filter,
   or pass the membership list in (signature change — deliberately NOT done
   here per the brief's "signatures unchanged" rule). Flagged in a code
   comment at `filtersForCampaign`.
2. **`syncCampaign` legacy-doc second fetch.** `syncCampaign` (not this
   track's file) looks for `e.kind === KIND_CAMPAIGN` to trigger its second
   fetch when the pubkey was unknown; a legacy-only 30078 doc would not
   trigger it. Posts still arrive via the doc itself, so this is minor —
   but Track C should align it when it touches sync.
3. **Popularity counting of legacy docs.** `countFormatUsage` counts only
   `KIND_CAMPAIGN` (30378) campaign events, so a legacy 30078 doc no longer
   counts toward template popularity (V79 kept legacy kind 1 counting for
   assists). Per the brief ("it imports KIND_CAMPAIGN, so it should follow
   automatically") this is the intended behavior — flagging in case the
   coordinator wants legacy counting restored.
