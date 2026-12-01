# V80 — Design: ring relays, our own relay, encrypted rings, AI helpers

Status: **proposed — waiting on Cade's sign-off.** No code in this round. Once the open questions (bottom) are answered, this splits into the build tasks listed in "Rollout".

Scope, from Cade (Dec 1):
- No Claude Artifact build: "too much work for what should effectively be a social media site." The hosted static site stays the only target.
- Encrypt ring events, add default relays, and run a dirt-cheap relay of our own. More relays must not split rings across people with different relay lists.
- AI, limited to **idea prompts** and the **campaign setup helper**. AI never writes post copy.

---

## 1. Rings follow their own relays (fixes "different people, different relays")

**Today.** Every sync, publish, removal and adoption uses the *viewer's* relay list (`nostr.loadRelays(localStorage)`, see `app.js` ~390/410/422/543/671). The invite link already carries relay hints (`campaignLinkFragment` → `naddrEncode({ relays })`), but nothing reads them when joining. So if Ana uses relays A+B and Ben uses only C, they never see each other's posts. That is the real reason adding relays felt dangerous.

**Proposal.** The relay set belongs to the **ring**, not the person:

1. **Recording the set.** A ring records `relays: [...]` when it is created: the default set at that moment. It goes in the campaign doc (kind 30078 content) and in the invite link (it already rides there as naddr relay hints).
2. **Joining.** Joining from a link stores the link's relays on the local ring.
3. **Reading and writing.** For a ring, the client uses `ring.relays ∪ personal extras`. Personal extras are only added, never required.
4. **Changing the set.** Changing a ring's relays republishes the campaign doc to old ∪ new relays, so members on the old set learn the move.
5. **Legacy rings.** Rings with no `relays` field fall back to today's behaviour, with `nos.lol` first.

With that in place, adding defaults is safe: a new ring gets the new defaults, and every member of that ring uses the same list.

**Default set for new rings:** `[our relay, wss://nos.lol, +1 more]`. Each one gets a live browser check before it ships (the V47/V76 rule still applies: the sandbox can't verify relays).

## 2. Our own relay

It only needs to store Cabal's own events: kinds 30078 and 78 with `["t","cabal"]`, plus 22242 for AUTH. Rejecting everything else keeps it tiny, spam-proof and cheap.

| Option | What it is | Cost | Upkeep |
|---|---|---|---|
| **A. strfry on a small VPS** | The standard C++ relay. A write-policy plugin ([Chief](https://github.com/0xtrr/chief) or [Noteguard](https://github.com/damus-io/noteguard)) whitelists our kinds and tag, and caps event size. | A few $/month for the smallest VPS (price unverified; check the provider). | Linux box: updates, TLS, backups. strfry's docs warn that a known relay gets hammered by spam traffic even when its write policy rejects the posts. |
| **B. Nosflare on Cloudflare Workers** | A serverless relay ([repo](https://github.com/Spl0itable/nosflare)) on Workers + D1/R2/Durable Objects. No server to maintain. | Possibly inside Cloudflare's free tier at our volume; the Workers Paid plan is the fallback. Its README claims 75–90% cheaper than traditional hosting, but gives no itemised numbers. **Price it against Cloudflare's current rates before committing.** | No box. A fork is needed to add the Cabal-only write policy. Different forks use different storage, so pick one and pin it. |

**Recommendation:** B if a pricing check shows the free tier covers us, otherwise A.

**Either way:**
- The relay config lives in a new `relay/` folder: policy file, deploy notes, and a health-check script.
- It stays **one of several** relays on every ring, never the only one. If it dies, rings keep working on the others.
- **NIP-42 AUTH is required to write.** V79 already AUTHs as the campaign key. Reads also require AUTH if we want rings to be unreadable even as ciphertext. That's optional, because encryption (section 3) already covers it.

## 3. Encrypted rings

### What gets encrypted

Only the event **`content`**: the campaign JSON (game, members' handles and names, posts, notes) and the post/assist JSON. **Tags stay public.**

| Stays public (tags / envelope) | Becomes ciphertext (content) |
|---|---|
| kind, `created_at`, campaign pubkey (random per ring) | game details, member names and handles |
| `["d","cabal:<id>"]`, `["t","cabal"]` | posts, quote text, URLs, notes |
| `["t","cabal:format:<id>"]` (which templates a ring runs) | removed-members list |
| `["a", …]`, `["e", …]`, `["cabal-post", <id>]` | assist status / timestamps inside content |

### Your question: does it break templating and node stringing?

**No, as long as one small fix lands first.**

- **Templates** are static (`data/formats.json`) and are never read from relays.
- **Template popularity** (`src/popularity.mjs`) counts rings and assists per template from relay events:
  - Kind 78 assists are counted from the public format **tag** only, so they are unaffected.
  - Kind 30078 campaign events **read `formatIds` from the content JSON first, and skip the event entirely if the content isn't JSON** (`countFormatUsage`, the `JSON.parse` → `continue` path). Encrypted content would make every encrypted ring vanish from the counts.
  - **Fix:** on unparseable content, fall back to the format tags (they're already published; `formatTagsFor`). That's a few lines plus a test. It ships *before* encryption.
- **Node graph** (`src/graph.mjs`, `node-view.mjs`) builds nodes and edges from local rings plus the static listable list. Format-node weights come from the popularity usage map above, so the same fix covers it.
- **Discovery** (`data/campaigns.json`, `campaigns.atom`) is a public static file by design and is not touched.

Template usage stays public. That's the price of popularity counts working without a server. Anyone can see "some ring runs template X", but not which game, who is in it, or what they posted.

### Scheme

- **Key:** `HKDF-SHA256(campaignSecretKey, salt="cabal", info="cabal-ring-content-v1")` → an AES-256-GCM key. Every member already holds the campaign secret, which comes from the link fragment and is never published, so every member can read and nobody else can.
- **Format:** `content = "cabal1:" + base64url(iv[12] || ciphertext+tag)`. The event is signed over the ciphertext as usual, so relays and signature checks don't change.
- **Crypto:** WebCrypto only (AES-GCM and HKDF are built in). No new dependencies, which keeps AGENTS.md's no-runtime-deps rule.
- **Reading:** content starting `cabal1:` is decrypted, anything else is legacy plain JSON. Decrypt failures are treated like malformed events and skipped with a `console.warn`.

### Rollout (mixed-version rings)

Rings contain people on different app versions. The auto-updater nudges them, but not instantly. So it ships in two steps:

1. **Read support only.** Decrypt if encrypted, plus the popularity tag fallback. Nothing writes encrypted yet.
2. **Write encrypted**, at least one release later.

### Limits, stated plainly in the app

- **Removed members still hold the key.** They can still read new events, exactly as they can read plaintext today. Real removal needs key rotation, which means a new keypair and a re-invite. That's out of scope; noted as a follow-up.
- **Old plaintext events stay readable** on relays. Nostr can't reliably delete them. The `PRIVACY_LINE` copy changes to: "New ring activity is encrypted; older activity and which templates a ring uses are public, and relays can't be made to forget."
- Timing and event counts per ring are still visible.

## 4. AI helpers (idea prompts, campaign setup)

This reverses part of the Nov 22 "Remove the AI" ruling, at Cade's request, Dec 1. The new rule for AGENTS.md:

> **AI may ask, suggest metadata, and summarise for the user. AI never writes post or quote copy, never inserts text into the composer, and is off until the user adds a key.**

### Shared plumbing

- **Opt-in.** Settings gets an AI section: a provider plus a key, stored in `localStorage` (`cabal.v2.ai`). This follows the webhook-URL precedent; the "no credentials stored anywhere" line in AGENTS.md is amended to say so. With no key there are no AI buttons, and nothing changes for users who don't opt in.
- **Calls go straight from the browser to the provider.** There is no Cabal server. Providers known to allow browser calls: Gemini (free tier), Anthropic (with its direct-browser-access header), OpenAI, OpenRouter, Groq. Others are marked "may not work from a browser."
- **Provider table and response handling** are ported from review-app's `src/providers.ts`, in JS.
- **What's sent:** only what's on screen for that action (the campaign's game name, tags and the post being amplified, or the pasted store text). Never handles, other members, or keys.
- **Output is validated before display.** Anything that doesn't match the expected shape is dropped, not shown.

### Idea prompts (composer)

- A **"Give me something to say"** button next to the quote composer.
- **The AI is asked for 3 questions** about the game or post that the user could answer in their own words. Example: "What surprised you the first time you played it?"
- **Validation:** each line must end in `?`, be ≤140 characters, and not quote 6 or more consecutive words from the original post (checked with the existing word 3-gram tooling). Lines that fail are dropped.
- **Display:** shown *above* the composer as prompts. There is no "insert" button, and nothing goes into the text box. The SimHash similarity meter is unchanged.

### Campaign setup helper (start a campaign / your game)

- The user **pastes** their Steam or itch page text. There is no fetching or scraping: AGENTS.md forbids scraping, and Steam blocks browser fetches anyway.
- The AI returns `{ "tags": [...], "summary": "one line" }`.
- **Display:** each tag and the summary appear as **"AI-suggested"** chips. The user taps to accept each one, and can edit everything.
- The summary is **campaign card metadata**, not a post. It never feeds a template caption, which keeps the "templates are structure + disclosure, never fill-in-the-blank captions" rule intact.

## 5. Data: did the ring actually work? (added Dec 1, Cade: "useless without data of some kind")

### Scraping X: no

- AGENTS.md hard-bans scraping and browser automation.
- It breaks X's terms, and accounts get banned. A ring tool that gets its members banned is worse than no data.
- X actively fights it, so a scraper breaks every few weeks.

Everything below gets real numbers without it, cheapest first.

### a. Bluesky: free real engagement numbers, today

- Bluesky's public AppView API is free and needs no key.
- Given a post URL, `app.bsky.feed.getPosts` returns like, repost, quote and reply counts.
- Ring members already record their quote URL when they tap "I posted it". So for every Bluesky post in a ring we can show live engagement, plus totals per ring and per template, with no account.
- **Verify from a live browser before building:** whether `public.api.bsky.app` allows browser (CORS) calls.

### b. X with each member's own API key

- X moved to **pay-per-use credits**, bought upfront in the Developer Console, with no subscription. Reads are capped at 3M posts/month. [docs.x.com/x-api/getting-started/pricing](https://docs.x.com/x-api/getting-started/pricing)
- One third-party guide quotes reads of *your own account's* data at $0.001 per resource (1,000 for $1). **Unverified against X's rate card.** If true, checking a ring member's handful of quote posts costs fractions of a cent.
- **How it would work:**
  1. Each member optionally adds their **own** X key.
  2. Cabal fetches `public_metrics` (likes, reposts, quotes, replies, impressions) for **their own** quote posts only.
  3. The numbers go into the ring as an encrypted assist update, so the whole ring sees totals while each person only spends their own credits.
- **Catch: X's API refuses calls from web pages (no CORS).** It needs a tiny pass-through proxy: one Cloudflare Worker, the same account as the relay if we pick option B.
  - It forwards the request with the user's key and stores nothing.
  - It's a server, but a stateless ~30-line one. Its code lives in `relay/` and is auditable.
  - The key still lives only in the user's browser. The proxy sees it in transit, and the UI says so.
- Members without a key fall back to (c).

### c. Self-reported numbers

- Paste likes, reposts and views from X Analytics next to the post, labelled "self-reported".
- It's zero cost and works on every platform, and it's honest because it's labelled.

### d. Click and wishlist data the dev already owns

- Each ring member gets their **own Steam UTM link** (the UTM builder already exists).
- Steamworks then shows the game's dev exactly which member's post drove visits and wishlists. That's the number that actually matters, and it's first-party data with no scraping.
- The dev can optionally post the totals back to the ring.

### e. Deeplink-only counts (what we can already do)

- Count rings, posts made, and members who followed through, per template. That's mostly built (V46 popularity).
- It measures participation, not reach. Useful, but not enough on its own.

### Product shape (Cade, Dec 1): "free and socials-agnostic, usable as social media management; other APIs later, but X is a must"

There are two tiers. Everything that works for free keeps working for anyone who never connects anything.

| | **Free (default, any platform)** | **X connected (opt-in, member's own X developer app)** |
|---|---|---|
| Posting | Platform composers via Web Intents / by hand, as today | Same, **plus** "Post to X" from inside Cabal |
| Scheduling | Plan posts on a calendar; at the time, a reminder plus one tap opens the composer | Same reminder, but the tap posts through the API |
| Data | Posts made (e), Bluesky engagement (a), self-reported (c), Steam UTM (d) | Plus measured X `public_metrics` for the member's own posts (b) |
| Cost | $0 | The member's own X credits. AGENTS.md's verified anchor: **$0.20 per URL-bearing post** written via the API. Reads are cheap (see 5b) |

#### X posting: rules it changes, and the line it keeps

AGENTS.md says "No auto-posting… Posting happens only when a human taps Post in the platform's own composer." Proposed amendment:

> Posting may also happen through a platform API **when the human taps Post on that one post inside Cabal**, with their own account and their own developer credentials.
> Still banned: bulk, looped or unattended posting, auto-like/follow/comment/DM, and posting for another member.

#### Technical shape of X posting

- **Sign-in:** the member signs in with OAuth 2.0 (PKCE) to **their own** X developer app.
- **The proxy:** X's token and posting endpoints refuse browser calls. So they go through the same stateless pass-through Worker as 5b. It stores nothing and forwards each request once.
- **Token storage:** tokens live only in that member's browser. This needs the same AGENTS.md amendment as the AI keys: credentials allowed in the user's own `localStorage`, never committed, never synced to the ring.

#### Scheduling without a server

There are two options:

- **Reminder-at-time (recommended):** the PWA or tab shows the due post, and the member taps once.
  - Free and serverless.
  - It keeps the "human taps Post" rule.
  - It only fires while the app is open, unless the browser grants notifications, which installed PWAs usually do.
- **True unattended send:** needs a server that **holds members' X tokens** and posts on a timer (a Worker cron + storage).
  - That's a real backend with credential custody.
  - It breaks "no tokens stored anywhere", and it is exactly the unattended posting the rule above bans.
  - **Not proposed.** Listed only so it's a deliberate no.

#### Other networks later

Same adapter shape per platform (`src/platforms/<name>.mjs`: compose URL, optional API post, optional metrics). This mirrors Postiz's pattern only, re-implemented (AGPL rule).

- **Bluesky:** posting needs an app password or OAuth; reading is already free.
- **Mastodon / Threads:** come after X.

### What feeds template/ring popularity

Popularity becomes posts made (e), plus engagement from (a), (b) and (c), each labelled with its source. "Measured" and "self-reported" are never mixed silently.

**Proposed build order:** Bluesky metrics first (free, no key, immediate). Then the self-reported field. Then the X BYO-key + proxy if the X rate card holds up. UTM per member can ship any time.

## 6. Rollout (build tasks after sign-off)

| Task | What | Depends on |
|---|---|---|
| V80a | Popularity tag fallback for non-JSON content + test | — |
| V80b | Ring-carried relays: `ring.relays`, join reads link relays, client uses ring ∪ extras, relay-change republish | — |
| V80c | Our relay: `relay/` config + policy + deploy notes + health check; live-verify; add to defaults | Q1–Q3 below |
| V80d | Encrypted content, **read** support (`cabal1:`), privacy copy | V80a |
| V80e | Encrypted content, **write**, at least 1 release after V80d | V80d shipped |
| V80f | AI settings + provider module + AGENTS.md / REDESIGN-BRIEF rule change | Q4 |
| V80g | Idea prompts in the composer | V80f |
| V80h | Campaign setup helper | V80f |
| V80i | Bluesky engagement for recorded quote URLs (per post, ring and template totals, source-labelled) | live CORS check |
| V80j | Self-reported engagement field on "I posted it" | — |
| V80k | X BYO key + stateless pass-through Worker for `public_metrics` of the member's own posts | Q6, Q1 |
| V80l | Per-member Steam UTM links + optional dev-posted totals | — |
| V80m | Platform adapter layer (`src/platforms/*.mjs`) wrapping today's intents | — |
| V80n | Planner: post calendar + reminder-at-time (notifications in the installed PWA) | V80m |
| V80o | X connect (OAuth 2.0 PKCE via the Worker) + "Post to X" on a human tap + metrics for own posts | V80k, Q7 |

Each task follows AGENTS.md: one file set, one acceptance test, a version.json patch bump per merge.

## 7. Open questions for Cade

1. **Relay host:** Cloudflare Workers (Nosflare) or a small VPS (strfry)? Whose account pays?
2. **Relay domain:** e.g. `relay.<your domain>`. Do you have a domain, or should we use the host's default subdomain?
3. **Read AUTH on our relay:** require it (rings invisible even as ciphertext to outsiders), or leave reads open (simpler; encryption already hides content)?
4. **AI providers:** start with the five that work from a browser (Gemini, Anthropic, OpenAI, OpenRouter, Groq), or fewer?
5. **Template usage stays public** under encryption (needed for popularity counts). OK, or should rings be able to hide it too (they'd drop out of popularity)?
6. **X data:** OK to run the stateless X pass-through Worker (section 5b)? And should anyone confirm the per-read price in X's Developer Console before we build it?
7. **Rule change for X posting:** OK to amend AGENTS.md so a human tap on one post inside Cabal may post through the X API (own account, own credentials), with tokens kept in that browser only? Unattended scheduled posting stays banned.
