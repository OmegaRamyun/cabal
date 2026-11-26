# V81 Track C — Relay adoption (V80 folded in) + NIP-42 member-key auth + rendezvous publish + incremental sync

Status: done (branch `task/V81-relay-adoption`, worktree `~/workspace/cabal-wt-v81-c`).
Base: main `c7ffc65` (v0.2.48). Files: `src/nostr.mjs` only (+ this file, `tests/v81-relay-adoption.test.mjs`).
`app.js` NOT edited — exact patch spec is in the track report to the coordinator.

## What changed in `src/nostr.mjs`

1. **Adopt-on-success (V80).** Pure helpers in the relay-list section:
   `unionRelays(configured, linkRelays)`, `adoptableRelays(linkRelays, answeredRelays)`,
   `adoptLinkRelays(storage, linkRelays, answeredRelays)` → `{ added, relays }` (persists
   via `saveRelays`). Only link relays that actually answered a fetch are adopted;
   a dead relay in a link is never adopted.
2. **Per-campaign rendezvous persistence.** `STORAGE_KEYS.rendezvous = "cabal.v2.rendezvous"`,
   a JSON map `campaignId → [relay urls]`; helpers `getRendezvousRelays` /
   `setRendezvousRelays`. Per-campaign, localStorage-only. The relays themselves are the
   adopted link relays, so they stay visible + removable in the Relays panel — there is
   no second, hidden relay list.
3. **NIP-42 member-key auth via the signer seam.** `publishCampaign` / `syncCampaign` /
   `mount()` accept `opts.memberSigner` / `ctx.memberSigner`: a function
   `(relayUrl, challenge) => signed kind 22242 event` built from the member secret key
   (Track A's `src/membership.mjs`; coordinator wires it at the call site). No member-key
   signer is constructed inside `nostr.mjs`, and `src/membership.mjs` is NOT imported.
   Without a member signer, campaign-key auth is exactly as before (tested).
4. **Publish targets — rendezvous + debounced backup.** `publishCampaign` gains
   `opts { backupClient?, backup?: 'debounced' | 'now' | 'never' }` (default `'debounced'`).
   Immediate publish goes to the rendezvous client only — never a fan-out to N relays.
   Backup to nos.lol is debounced: module-level per-campaign queue, coalesced by event
   id, 30s window (`BACKUP_DEBOUNCE_MS`), flushed by exported `flushBackupPublishes(client,
   { auth })` (explicit Sync action) or the timer. `'now'` bypasses the queue; `'never'`
   skips the backup. Failed flushes re-queue, never drop. Return shape additive:
   `results.backup = { mode, queued|sent }`. The debounce timer is `unref()`'d so it
   never holds a Node test process open.
5. **Incremental sync.** `filtersForCampaign(campaignId, pubkey, { since, limit })` adds
   `since`/`limit` when given, omits them when absent. `syncCampaign` reads the watermark
   from `campaign.nostr.lastSeenAt` (0 = first fetch, full state), passes
   `since` + `limit` (default 500, `opts.limit` overrides) when a watermark exists, and
   stamps the max `created_at` seen via pure `stampWatermark(campaign, maxCreatedAt)`
   (raises only). Merge is idempotent, so events equal to the watermark re-arriving
   (Nostr `since` is inclusive) is fine.
6. **One persistent connection.** `mount()` keeps ONE relay client per mount (created
   once, reused across Fetch/Publish clicks, `close()`d on destroy), invalidated only
   when the relay list or auth credential changes. `ctx.client` injection still wins
   (coordinator-injected clients are never closed by `destroy()`). No periodic timer,
   keep-alive, or liveness probe anywhere in this module — grep-confirmed, and a test
   pins it. `mount()` also passes `ctx.memberSigner` / `ctx.backupClient` through and
   flushes the backup on explicit Fetch when `ctx.backupClient` is set
   (`ctx.backupAuth` overrides the flush credential, else `ctx.memberSigner`).
   `mount()` also renders a one-shot adoption notice when the coordinator passes
   `ctx.adoptionNotice` (the `#c=` join handler threads it via `renderCampaign` →
   `renderSyncPanel` → `nostr.mount`; see the exact patch spec in the track report).

## Consent verdict: SHIP

Adoption does not break the opt-in principle. The user deliberately opened this ring's
invite link (an explicit act aimed at this ring); adoption is limited to the link relays
that actually answered; it is visible (the relay appears in the Relays panel) and
reversible (the existing Remove button); a dead relay is never adopted; and if the union
fetch finds nothing, the existing "Couldn't reach the relays" error stays and nothing is
adopted. The opt-in list is not silently grown — it is grown once, on purpose, with a
plain notice (coordinator's patch spec carries the copy).

## Request budget — rendezvous relay (Nosflare) at 5 users (this track owns it)

Sources: Cloudflare Workers pricing docs, https://developers.cloudflare.com/workers/platform/pricing/
(checked 2026-11-26 via search): Workers Free = 100,000 requests/day; "WebSocket connections
made to a Worker are charged as a request, representing the initial Upgrade connection…
WebSocket messages routed through a Worker do not count as requests." Durable Objects Free =
100,000 requests/day (separate meter, includes HTTP requests, RPC sessions, WebSocket
messages); incoming WebSocket messages are billed at a 20:1 ratio per secondary sources
(Cloudflare's own table lists WebSocket messages as a DO request type — treat 20:1 as the
assumption to confirm against Nosflare's actual implementation; the pessimistic 1:1 case
is computed below too). DO SQLite rows written: 100,000/day free.

Assumptions (ordinary ring activity): 3 app opens/user/day; 2 posts + 5 assists/user/day
(7 events/user/day); one persistent WebSocket per mount; incremental fetches (since+limit);
backup publish debounced to at most one flush per open (usually zero — only when something
was published); no heartbeat/presence polling; no fan-out.

Worker meter: 1 Upgrade per app open (messages after connect are free at the Worker layer).
5 users × 3 opens × 1 = **15 Worker requests/day** (30/day even doubling for reconnects).
That is **0.015–0.03% of the 100,000/day free tier**. The nos.lol backup costs zero Worker
requests (it is a public relay, not Cloudflare). The static site (Pages) does not consume
Worker requests.

Durable Object meter: inbound messages per user/day ≈ 3 opens × ~3 control messages
(REQ + AUTH + CLOSE) + 7 EVENT publishes ≈ 16 messages → 80 messages/day for 5 users.
At the 20:1 ratio ≈ **4 DO requests/day**; at pessimistic 1:1 = 80/day. Either way ≤0.08%
of the 100,000/day DO free tier. DO rows written: 5 × 7 = **35 rows/day** vs 100,000/day.
DO duration: the object hibernates when idle (no polling), so ~0 billable duration.

Verdict: the total sits **orders of magnitude inside** the free tier on every meter. Nothing
needs cutting. The binding constraint to watch is not requests but the DO 20:1 assumption —
if Nosflare's implementation billed inbound messages 1:1, the total is still 80/day, so
the conclusion does not change.

## V81 follow-up decision — posts filter `authors` vs member keys (Track C's call)

**Decision: drop `authors` from the posts/assists filter.** `filtersForCampaign` now
returns `[{ kinds: [30078], "#d": [...], authors: [campaign pubkey] }, { kinds: [78],
"#a": [campaignAddress] }]` — the second filter has no `authors` key. Signature unchanged.

**Why.** Track A (commit `0f0a388`) made `applyRelayEvents` accept member-signed posts
against the membership doc (`memberPubkeys`), but left the fetch filter at
`authors: [campaign pubkey]` as an open item. Member-signed posts are authored by member
keys, so that filter silently missed them on fetch (rings were not stranded — the campaign
doc carries posts — but direct post fetch missed member writes).
- The `#a` tag already scopes precisely to this campaign (it embeds the campaign pubkey
  + id); the authors constraint was redundant scoping valid only while author == campaign key.
- Rejected alternative (pass the membership list in): membership is dynamic — members join
  after the link is issued, and a stale authors list would silently miss a new member's
  posts. Enforcement is client-side anyway (Track A's merge rejects non-member writes), so
  extra tagged events from strangers cost a few bytes and are dropped on merge.
- The campaign-doc filter KEEPS `authors: [pubkey]` — the doc / membership doc are still
  signed by the campaign key.
- Coupling note: the fetch half (this change) and the merge half (Track A's
  `applyRelayEvents` membership check) ship together. Either half alone leaves member
  posts unfetched-or-rejected; together they work, and legacy rings keep the campaign-key
  fallback on both halves.

**Test impact.** The v79 test that pinned the old filter shape
(`tests/v79-nostr-auth-kind-migration.test.mjs`, "filtersForCampaign queries kinds
[30078, 78]…") was updated to the new shape — that one assertion, flagged here. New test
in `tests/v81-relay-adoption.test.mjs`: posts filter has no `authors`, doc filter keeps
them, and a member-signed post event matches the new filter but not the old one.

**Merge-integration flag (not this track's change — kind constants are Track A's).**
Track A also flagged that `syncCampaign`'s second-fetch check (`e.kind === KIND_CAMPAIGN`)
will not trigger for a legacy-only 30078 doc once `KIND_CAMPAIGN` becomes 30378. This
branch is still on main's constants (30078), so the check is correct here; the coordinator
must align it to `e.kind === KIND_CAMPAIGN || e.kind === KIND_CAMPAIGN_LEGACY` (or
equivalent) when merging Tracks A + C. Posts still arrive via the doc itself, so this is
minor, but it is a real merge-time edit.

## Tests

`tests/v81-relay-adoption.test.mjs` — 17 tests, all pass. Full suite: 679 tests, 678 pass,
1 fail = known v38 flake (`tests/v38-sustained-model.test.mjs:268`,
"latestPost / latestActivity / postAssists") — named, not chased.
Coverage: union dedupe/normalization; adoptable excludes dead; adopt persists only answered
+ re-adopt is a no-op + dead-only link adopts nothing; rendezvous round-trip/normalize/clear/
corrupt-map; filters since/limit present-or-absent; posts filter drops `authors` (member-signed
post matches the new filter, not the old one) while the doc filter keeps them;
syncCampaign first-fetch-no-watermark → stamp → second-fetch since+limit, memberSigner as
fetch auth + campaign-key fallback; backup debounce coalescing by event id + flush-once +
'never'/'now'/failed-flush-requeue/no-client-keeps-queue; member-signer AUTH event carries
the member pubkey (not campaign key) + campaign-key fallback; mount() renders the
one-shot adoption notice from ctx.adoptionNotice (and none without it) and reuses one
client across two Fetch clicks, closing it on destroy (fake-DOM test); no periodic timer
in module.

## Manual checks still needed (coordinator / live verification)

- `mount()` persistent-client behaviour in a real browser: open the Sync panel, Fetch,
  Publish, Fetch again — one WebSocket upgrade per mount (DevTools Network: one `wss://`
  connection, reused). Route away → socket closes.
- Live two-browser round-trip (V80 case): Alice's ring lives on one relay only; Bob,
  configured to a DIFFERENT relay only, opens Alice's short link, joins, posts, Alice
  sees it; adoption notice shows; dead relay in a link is not adopted.
- `app.js` patch spec (exact) is in the track report — it is the coordinator's edit, not
  this branch's.
