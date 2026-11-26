# V81 — Nostr, fixed (coordinator file)

**Order:** Cade, 2026-11-26 ~14:00 CST ("Sure. Fix.") — deep-research option #1.
**Brief:** `~/workspace/cabal-bench/nostr-fixed-v81-brief-2026-11-26.md`
(V80 brief `join-adopts-link-relays-brief-2026-11-25.md` folded in — no separate V80 round.)
**Version:** 0.2.49 (`version.json`, updatedAt 2026-11-26T20:29:33Z).
**Base:** main c7ffc65 (v0.2.48). Branch `task/V81-nostr-fixed` (workers used per-track branches; coordinator merged on main).

## What changed

- **Dedicated kind 30378** for the campaign doc (verified unassigned; fallback 31378 unused). Legacy 30078 decode-only; nothing constructs kind 30078 or kind 1. Posts/assists stay kind 78.
- **Per-member keys + membership doc** (`src/membership.mjs`): each browser generates its own keypair on join (`cabal.v2.memberKeys`), the campaign doc carries `memberPubkeys` (cap 50, campaign-key signed). Clients accept posts only from listed member pubkeys; rings with no `memberPubkeys` keep the legacy campaign-key fallback.
- **AES-GCM encryption** (`src/envelope.mjs`, prefix `cabal-enc:v1:`): payloads are ciphertext on the relay; pubkeys, timestamps, kinds and tags stay plaintext. Decrypt-before-merge; undecryptable events dropped and counted (`decryptFailed`).
- **Rendezvous relay + V80 adoption** (`src/nostr.mjs`, `app.js`): join fetches from the UNION of configured + link relays; only relays that actually answered are adopted (visible in Relays panel, reversible, dead never adopted); rendezvous map `cabal.v2.rendezvous` per campaign; share link carries rendezvous relays first.
- **NIP-42 member-key auth:** publish/fetch AUTH as the member key when one exists (campaign key fallback; ephemeral session key — generated once, never stored — for read-only fetches, since the rendezvous relay requires AUTH to subscribe at all).
- **Publish to rendezvous + debounced backup to nos.lol** (30 s window, logical-record coalescing — the queue key is the record, not the event id, because re-encryption re-randomizes the id; `flushBackupPublishes()` on explicit Sync).
- **Incremental sync:** `nostr.lastSeenAt` watermark, `since` + limit 500; one persistent WebSocket per mount; no heartbeat/presence polling.
- **Defaults:** `DEFAULT_RELAYS = ["wss://cabal-relay.cadecollinson64.workers.dev"]`; `BACKUP_RELAYS = ["wss://nos.lol"]`. PRIVACY_LINE updated to the encrypted copy.

## Volume constraint (Cade, Nov 26 ~14:03 — binds the round)

Minimize Worker / Durable Object requests; the Signal/Cigarette telemetry Workers hit free-tier limits and this relay must not repeat that. Design answers: one persistent WS subscription, incremental sync only, batched/debounced backup, cached membership doc/keys, no heartbeat polling, no redundant fan-out.
**Math (5 users, ordinary ring activity):** Workers ≈ 15 req/day (0.015% of the 100k/day free tier); Durable Objects ≈ 4–20/day (0.02%, 20:1 WS-message ratio assumed — conclusion unchanged even at 1:1, 80/day, 0.08%); D1 ≈ 350 rows written/day (0.35%), ~250 rows read/day. **Orders of magnitude inside the free tier; nothing needs cutting.** Even at 100× traffic (500 users) the tightest meter (D1 rows-written) is ~35%, still inside.
**Caveat (real):** all three meters are account-wide, shared with the cigarette-protocol telemetry Worker/D1 on this account — if telemetry trips the shared cap again the relay gets Error 1027 too. Fix/cap telemetry separately; Workers Paid ($5/mo) removes the cliff.

## Nosflare relay (Track D — LIVE and verified)

- **URL: `wss://cabal-relay.cadecollinson64.workers.dev`** (Nosflare v7.9.45, Worker + Durable Object + D1 `cabal-relay` ffa3a61c-0e1d-4eec-b7f0-8d718f000f31; account 263da5d156247f8ab70e31059b9a55ef, subdomain cadecollinson64). `PAY_TO_RELAY_ENABLED` true → false; name "Cabal Relay"; `AUTH_REQUIRED` left true. Deployment be2a926ddc5f4660ad20a8199367c59f. Deploy scratch: `~/workspace/cabal-bench/nosflare-deploy/` (verify.mjs, metadata.json, NOTES.md).
- **Live proof (Node verify.mjs):** WS open → relay sent `AUTH` challenge; signed kind 22242 answer → `OK … true`; published kind 1 test event `e3032ef1ba71f4bfa243d61bbb158ceda710d6736ac2ff147c74878211526661` → `OK … true, "Event saved successfully"`, REQ by id returned it, content matched, EOSE received; unauthenticated publish → `OK … false, "auth-required: authenticate to publish events"`; unauthenticated REQ → `CLOSED … "auth-required: authentication required to subscribe"`; NIP-11: name "Cabal Relay", `auth_required: true`, `payment_required: false`, NIP-42 listed.

## Tracks + merges (all local — `git push` fails from this sandbox, no GitHub credentials; parent must push)

| Track | Branch | Commit | Merge |
|---|---|---|---|
| A kind + membership | task/V81-kind-membership | 0f0a388 | c8d2d10 |
| B encryption | task/V81-encryption | 3ad8943 | 17075f3 |
| C relay adoption + NIP-42 + rendezvous + incremental sync | task/V81-relay-adoption | f2094cc | 4d33572 |
| D Nosflare deploy | (scratch dir) | — | live, verified |

Coordinator merge fixes: import conflict (kept both), `filtersForCampaign` merge (both campaign kinds + since/limit + no-`authors` posts filter), `syncCampaign` merge (decrypt-before-merge + watermark + `decryptFailed`), backup-queue logical-record key (encryption re-randomizes event ids), legacy-doc second-fetch check aligned to `KIND_CAMPAIGN || KIND_CAMPAIGN_LEGACY`.

## Coordinator integration (this file's round, on main)

- **Member-key signing (real bug found at merge):** Track C's queue + Track B's encryption were fine alone, but `publishCampaign` still signed posts with the campaign key — and Track A's merge rejects campaign-key-signed posts on any ring WITH `memberPubkeys`. Shipping as-is would have made the creator's posts vanish after the first join. Fix: `publishCampaign` gains `opts.memberKeypair` + `opts.campaignEventOnly`; posts/assists member-signed on V81 rings, campaign-key signed on legacy rings; throws "Member key required…" when a V81 ring has no member keypair (fail loud, never silent loss). `ensureMemberInDoc()` helper in `src/membership.mjs`. Sync panel re-ensures membership + persists via `onMerged` before the pass loop. `#c=` join handler: member-key generation + campaign-event-only membership republish (`backup: "never"`, try/catch — join continues if the relay is down; next Publish retries) + adopt-on-success + notice threading.
- **Ephemeral AUTH for read-only fetches:** the rendezvous relay requires AUTH to subscribe; a read-only ring has no key. `syncCampaign` falls back to a session-scoped ephemeral keypair (generated once, never stored) — proves nothing about membership, gives the relay a stable identity to rate-limit. Only used when a relay demands AUTH.
- **App wiring:** `renderSyncPanel(campaign, { notice })` passes `memberSigner` (from `loadMemberKeypair`), module-level backup-client singleton (one nos.lol client per session), `adoptionNotice`; `#c=` handler passes campaign-key auth on the join fetch; share link rendezvous-first (deduped); `DEFAULT_RELAYS` → Nosflare, `BACKUP_RELAYS` = nos.lol; PRIVACY_LINE → encrypted copy; kind-30078 comments → kind-30378.
- **Tests:** 702 total, **701 pass, 1 fail = known v38 flake** (`tests/v38-sustained-model.test.mjs:268`, random post-id ordering — same failure as every main merge since v38; CI is red for this reason, Pages deploy does not gate on tests). New: `tests/v81-member-signing.test.mjs` 6/6 (member-key signing, fail-loud, legacy fallback, campaignEventOnly, fetch+merge round-trip).

## Decisions taken in-round

- **Posts filter drops `authors`** (Track C, closing Track A's open item): the `#a` tag already scopes precisely to the campaign; the membership list would go stale; enforcement is client-side anyway. Campaign-doc filter KEEPS `authors: [pubkey]`.
- **Consent verdict: SHIP** (Track C): adoption doesn't break opt-in (deliberate link-open, visible in Relays panel, reversible via Remove, dead never adopted, nothing adopted on failed fetch).

## Still pending (NOT blockers for this round — do not silently do them)

1. **Allowlist:** `allowedPubkeys` currently empty/allow-all on the relay; once the 5 member pubkeys exist, add them + kind 30378 to `src/config.ts`, rebuild, re-`script-put` with the same metadata. AUTH is enforced meanwhile.
2. **NIP-11 identity** still shows the upstream author's pubkey/contact (`d49a9023…`, `lux@fed.wtf`) — cosmetic; replace with a Cabal identity when one exists.
3. **Daily DB-maintenance cron** (`0 0 * * *`) not set via API; pruning threshold 9 GB, years away at 5 users — set via `PUT /workers/scripts/cabal-relay/schedules` when convenient.
4. **Free-plan defaults** (10 ms CPU/invocation; wrangler.toml asks 300000 for paid) — monitor; upgrade to Paid if a request ever exceeds 10 ms CPU.
5. **Push to GitHub + Pages deploy** — blocked in-sandbox (no credentials). Parent must push main; live site only updates after that push.
6. **Live two-browser verification of the SHIPPED build** (Alice creates a ring, Bob joins via short link on a different relay, posts, Alice sees it; zero kind 30078/1 published; ciphertext on the relay; NIP-42 auth on record; dead-relay-not-adopted + stranger-write-rejected negatives) — runs against the live site after the push, or a local server before it. Verdict log: `~/workspace/cabal-bench/ship-verdict-log-v81.md`.

## Out of scope (not done, per brief)

End-user guide (written AFTER this round from the verified shipped build), dumb-store backend, Automerge/Keyhive, VPS relay, Primal in defaults, Yjs spike, export/backup, V71+ tagging.
