# V80 — Design: ring relays, our own relay, encrypted rings, AI helpers

Status: **proposed — waiting on Cade's sign-off.** No code in this round. Once the open questions (bottom) are answered, this splits into the build tasks listed in "Rollout".

**Positioning (Cade, Dec 1):** Cabal replaces the grey-market Telegram/WhatsApp game-advertising rings. Those cost nothing, and neither may Cabal. Every feature must work **free, with no paid API, and on any social network**. Nothing that asks members to pay ships.

**Decided Dec 1:** relay on **Cloudflare Workers via Nosflare** (section 2). The **X API is dropped** entirely: no BYO key, no proxy, no X posting.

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

**Decision: B (Nosflare on Cloudflare Workers).** Cost check, Dec 1, from Cloudflare's docs:
- **Workers Free includes SQLite-backed Durable Objects:** 100,000 requests/day and 5 GB of storage. ([pricing](https://developers.cloudflare.com/durable-objects/platform/pricing), [limits](https://developers.cloudflare.com/durable-objects/platform/limits))
- **WebSocket traffic is cheap:** incoming messages bill at 20:1, outgoing messages and pings are free, and hibernated idle sockets cost no duration.
- **What that means for Cabal:** one sync is about 1–2 billed requests, so the free tier covers tens of thousands of syncs a day. Expected cost: **$0/month**. A VPS (option A) would be a few $/month plus upkeep.
- **What happens at the limit:** over the free limit, requests **fail** (no surprise bill) until 00:00 UTC. The ring's other relays carry it, and Workers Paid is the upgrade path if Cabal outgrows free.
- **Before deploying:** pick or fork a Nosflare variant that stores everything in **Durable Objects SQLite only**. Some variants use D1/R2/KV, which may not fit the free tier. Then add the Cabal-only write policy.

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

And no X API either: it costs money per post, which members of a free ring tool won't pay (Cade, Dec 1). Everything below is free, cheapest first.

### a. Bluesky: free real engagement numbers, today

- Bluesky's public AppView API is free and needs no key.
- Given a post URL, `app.bsky.feed.getPosts` returns like, repost, quote and reply counts.
- Ring members already record their quote URL when they tap "I posted it". So for every Bluesky post in a ring we can show live engagement, plus totals per ring and per template, with no account.
- **Verify from a live browser before building:** whether `public.api.bsky.app` allows browser (CORS) calls.

### b. Self-reported numbers

- Paste likes, reposts and views from X Analytics next to the post, labelled "self-reported".
- It's zero cost and works on every platform, and it's honest because it's labelled.

### c. Click and wishlist data the dev already owns

- Each ring member gets their **own Steam UTM link** (the UTM builder already exists).
- Steamworks then shows the game's dev exactly which member's post drove visits and wishlists. That's the number that actually matters, and it's first-party data with no scraping.
- The dev can optionally post the totals back to the ring.

### d. Deeplink-only counts (what we can already do)

- Count rings, posts made, and members who followed through, per template. That's mostly built (V46 popularity).
- It measures participation, not reach. Useful, but not enough on its own.

### Social media management, the free way

- **Platform adapters:** one adapter per network (`src/platforms/<name>.mjs`: compose URL / Web Intent, how to record the posted URL, optional free read API). Today's intents move behind it, and adding a network later is one file.
- **Planner:** a post calendar per ring, with reminders at the planned time. These show in-app, plus browser notifications in the installed PWA. One tap opens that platform's own composer with the draft ready. Free, serverless, and posting stays a human tap.
- **No unattended posting and no paid APIs.** "Post while I'm away" would need a server holding members' logins. That's a deliberate no.

### What feeds template/ring popularity

Popularity becomes posts made (d), plus engagement from (a) and (b), each labelled with its source. "Measured" and "self-reported" are never mixed silently.

**Proposed build order:** Bluesky metrics first (free, no key, immediate), then the self-reported field. UTM per member can ship any time. X numbers come from members typing them in from X Analytics (self-reported, labelled).

## 6. Rollout (build tasks after sign-off)

| Task | What | Depends on |
|---|---|---|
| V80a | Popularity tag fallback for non-JSON content + test | — |
| V80b | Ring-carried relays: `ring.relays`, join reads link relays, client uses ring ∪ extras, relay-change republish | — |
| V80c | Our relay: Nosflare (Durable Objects SQLite variant) on Cloudflare Workers Free; `relay/` holds the fork pin, Cabal-only write policy, deploy notes, health check; live-verify; add to defaults | Q1–Q2 below |
| V80d | Encrypted content, **read** support (`cabal1:`), privacy copy | V80a |
| V80e | Encrypted content, **write**, at least 1 release after V80d | V80d shipped |
| V80f | AI settings + provider module + AGENTS.md / REDESIGN-BRIEF rule change | Q4 |
| V80g | Idea prompts in the composer | V80f |
| V80h | Campaign setup helper | V80f |
| V80i | Bluesky engagement for recorded quote URLs (per post, ring and template totals, source-labelled) | live CORS check |
| V80j | Self-reported engagement field on "I posted it" | — |
| V80l | Per-member Steam UTM links + optional dev-posted totals | — |
| V80m | Platform adapter layer (`src/platforms/*.mjs`) wrapping today's intents | — |
| V80p | Simplify: cut the section 8 list, 3-place nav, merge template systems, inline composer checks, node graph as optional Map | Q6 |
| V80q | Kickstarter ring type: KS link, phases in the planner, per-member referral tags, countdown | V80n |
| V80r | Discord webring board: linked webhooks in the encrypted ring, live-edited board message, post cards, announcement-channel setup guide | V80d |
| V80s | Lightning donation item (`snugglymarsh731@walletofsatoshi.com`; copy, `lightning:` link, in-browser QR) | — |
| V80t | Worker `/tags` endpoint (Steam official API → SteamSpy fallback; itch public page on tap) + tag chips on "Your game" + matchmaking/discovery use them + AGENTS.md carve-out | V80c |
| V80u | Cabal Discord bot on the Worker: HTTP interactions, `/ring board/join/next`, `/webring add/list`, live board edits | V80c, V80r, Q7 |
| V80n | Planner: post calendar + reminder-at-time (notifications in the installed PWA), one tap opens the platform composer | V80m |

Each task follows AGENTS.md: one file set, one acceptance test, a version.json patch bump per merge.

## 8. Simplify the app (Cade, Dec 1: "simplify… recommend things to cut… not a fan of the random calculator tools")

### The core loop (keep and make it the whole app)

**Your game → a ring → your turn → write it yourself → post on the platform → the ring sees it.** Plus finding rings to join.

**Navigation drops to 3 places:**

- **Home:** your game, your rings, whose turn it is, and the planner (section 5).
- **Discover:** rings with similar games, plus popular rings.
- **Settings:** relays, AI key (optional), Discord webrings (section 10), terms, donate (section 11).

### Recommended cuts (≈3,000 of ~14,750 lines)

| Cut | Lines | Why | What survives |
|---|---|---|---|
| **Tools page** (`#/tools`) | — | A drawer of unrelated utilities | Nothing as a page. The useful bits move into the ring flow (below) |
| Kickstarter **calculator** (`expectedBackers`, `expectedRaise`, `goalCheck`, `compareCases`, presets) | ~70 of 124 | Guesswork math. Only the 32% figure is real, and it's a site-wide average, not a forecast | `buildReferralLink` / `buildTagList` move into the Kickstarter ring type (section 9) |
| Steam **attribution-rule explainer + builder UI** | ~300 of 453 | Reference text nobody reads mid-campaign | The UTM link function, used automatically: every member's draft gets their own UTM link (section 5c) |
| **Pre-post checklist** page | 665 | Duplicates the composer | 3 inline checks in the composer: own words (similarity meter), disclosure line present, original attached |
| **Field journal / gamification** (`gamify.mjs`) | 514 | Extra scorekeeping on top of the job; AGENTS.md already bans points and streaks for posting | Nothing |
| **Animated ash/ember background** (`background.mjs`) | 673 | Pure atmosphere: CPU and battery on phones, scrim workarounds for legibility | A static CSS gradient in the same palette |
| **Atom feed** (`atom.mjs`, `campaigns.atom`, generator) | 128 + script | The list it mirrors is empty, and feeds aren't how devs find rings | `data/campaigns.json` |
| **Intro theory pages** | most of 270 | Long reference copy | One "How Cabal works" card (already the V65 onboarding card) |
| **Two template systems** (`templates.mjs` CAMPAIGN_TEMPLATES and V45 formats) | 327 | Two words for one idea confuses everyone | One concept, **formats**: the shape a ring runs, with structure and a disclosure line |

### Decided (Cade, Dec 1)

- **Node graph stays as an optional "Map" view.** Discover defaults to a plain list, with a Map toggle that opens the node graph.
- **Matchmaking stays** (`match.mjs`): "necessary at some point". It gets fed by real tags from Steam and itch (section 12) instead of hand-typed ones.
- **Demo data:** keep, but one demo ring instead of three.

## 9. Kickstarter as a first-class ring type

**Game links** gain a **Kickstarter URL**, either the pre-launch page or the live campaign. It counts as a real game page for listing (`discovery.isListable`), alongside Steam/itch.

**Ring type: "Kickstarter".** Pick it when starting a ring and it brings:

- **Phases:**
  - **Pre-launch:** "follow the project" pushes.
  - **Launch day:** a planner reminder for every member at the launch hour.
  - **Mid-campaign:** stretch goals and updates.
  - **Last 48 hours:** the closing push.

  Each phase is a planner slot (section 5) with a format suited to it.
- **Per-member referral tags (free, real data):** each member's draft automatically uses their own Kickstarter **referral tag** link (`?ref=<tag>`, via the existing `buildReferralLink`). The creator's Kickstarter dashboard then shows pledges per member. That's first-party data, with no API, no scraping and no cost. Members who want to share totals type them into the ring, labelled "from Kickstarter dashboard".
- **Countdown on the ring page:** days left and the next phase. Just dates, no projections.

**No calculator.** Nothing predicts backers or money raised.

## 10. Discord #webrings

**What exists:** `discord.mjs` already posts ring announcements into a Discord channel through that channel's **incoming webhook**, sent from the browser with the URL in the user's localStorage.

**What a webring is here:** a group of dev servers, each with a `#webring` channel, sharing each other's games. Three free layers, cheapest first:

1. **The server's #webring board, kept up to date by Cabal**
   - A ring can link one or more Discord webhooks: one per server in the webring.
   - Cabal posts a **ring board message** (this week's games, whose turn it is, join links) and **edits that same message** as the ring changes. Discord lets a webhook edit its own messages, so the channel shows a live board instead of a stream of spam.
   - New posts ("Ana posted about Starlight Salvage") go out as short cards with deep links.
   - **Where the webhook URLs live:** inside the encrypted ring doc (section 3), so any member's Cabal can update the board.
   - **Caveat:** a webhook URL is a write credential to that channel. It's shared only inside the ring, encrypted, and the server admin can delete and recreate it any time. The UI says so in plain words.
2. **Cross-server webrings with Discord's own Follow button**
   - Each server's `#webring` is an **announcement channel**. Servers in the webring follow each other's channels, and Discord copies posts across servers natively.
   - Discord's limits apply: 10 publishes per hour per channel, a channel follows at most 10 others, and @everyone is stripped.
   - Cabal can't press Follow for you, so it generates the setup checklist and the roster of member servers. Each admin taps Follow once.
3. **The Cabal Discord bot (planned, Cade: "a neat idea"), on the same Cloudflare Worker as the relay, free**
   - **How it runs:** over Discord's **HTTP interactions** (slash commands POST to the Worker), so there's no always-on gateway process and it fits Workers Free.
   - **Commands:**
     - `/ring board <invite link>`: posts the live ring board in this channel, then keeps it edited.
     - `/ring join <invite link>`: replies with the join link and the ring's games (the join itself happens in Cabal, where the key stays in the URL fragment).
     - `/ring next`: whose turn it is and the next planner slot.
     - `/webring add` / `/webring list`: keeps the roster of servers in a webring and prints the announcement-channel follow steps.
   - **What the bot knows:** only what a ring publishes, read from our relay. Encrypted ring content is **never** given to the bot. A board shows only what a member explicitly chooses to post to that server (the same data a webhook post would carry).
   - **Setup:**
     - You create the Discord application once (dev portal).
     - The bot's public key and token are stored as Worker secrets. They're ours, not users' credentials.
     - Servers add it with Discord's normal invite link and only the permissions it needs: send messages, use slash commands.
   - **Layers 1–2 still ship first.** The bot replaces the webhook copy-paste for servers that install it.

**Invite links that preview properly in Discord:** the ring data lives in the URL `#fragment`, which Discord's link preview never sees. So shared links show a generic card. A static Open Graph title, description and image on `index.html` makes them at least look like Cabal. Proper per-ring previews would need a server, so that's skipped.

## 11. Donations (Lightning)

- A **"Support Cabal ⚡"** item in Settings and the footer.
- **Address:** `snugglymarsh731@walletofsatoshi.com` (Cade, Dec 1), kept in one constant so it's easy to change.
- **What it shows:** the Lightning address as text, a copy button, a `lightning:` link (opens a wallet if one is installed), and a QR code drawn in-browser. Static, no server, no tracking.
- **Wording:** never shown as a paywall or a nag, and optional by design, like the rest of the app.

## 12. Real Steam and itch tags for matchmaking and discovery

**Goal:** a member pastes their Steam or itch link and Cabal fills the game's tags, so matchmaking and "similar games" run on real store tags instead of whatever people type.

**The browser can't do it alone:** Steam and itch don't allow other websites to read their pages or APIs from a browser. So the lookup runs on our **Cloudflare Worker** as a tiny endpoint:
- **Request:** `GET /tags?url=<store link>` → `{ tags: [...], source }`.
- **Cost:** it's stateless and cached per game for a day, which keeps it inside the free tier.

**Steam, through official endpoints (no scraping):**
- The store's own Web API returns a game's **user tags** by app id: `IStoreBrowseService/GetItems` with tag data requested, and tag names from `IStoreService/GetTagList`.
- **Verify both live when building**, including whether a Web API key is needed (one would be ours, stored as a Worker secret).
- If those turn out to need more than we can use, the fallback is **SteamSpy's free public API**, which returns a game's tags with vote counts. It's third-party, so it gets labelled "via SteamSpy".

**itch.io, reading the public game page:**
- itch has no public tags API. The tags are on the game's public page ("More information → Tags").
- The Worker reads that one page **only when the member taps "Get tags"** for their own linked game.
- That's narrower than what AGENTS.md's "no scraping" was written to stop (bulk crawling and harvesting accounts or posts). The rule gets an explicit carve-out:

  > **Allowed:** reading the public tags of a game page that a member links, once per tap, through Cabal's Worker.
  > **Still banned:** crawling, bulk collection, logged-in pages, and anything about people rather than games.
- The parser is small and fails soft: if itch changes its page, the member just types tags as today.

**Everywhere:**
- Fetched tags show as chips the member can remove or add to.
- They're saved on the game and published with the ring, and matchmaking and discovery use them.
- The AI setup helper (section 4) stays the fallback for pasted text from any store.

## 7. Open questions for Cade

1. **Cloudflare account:** yours? Deploy needs your login. I'll write the steps, and you click through them, or run the one deploy command.
2. **Relay domain:** a custom domain (`relay.<yours>`), or the free `*.workers.dev` address?
3. **Read AUTH on our relay:** require it (rings invisible even as ciphertext to outsiders), or leave reads open (simpler; encryption already hides content)?
4. **AI providers:** start with the free-tier-friendly ones (Gemini free tier, Groq free tier), plus Anthropic/OpenAI/OpenRouter for people who already pay? The AI stays optional: with no key, nothing changes.
5. **Template usage stays public** under encryption (needed for popularity counts). OK, or should rings be able to hide it too (they'd drop out of popularity)?
6. **Cuts in section 8** (matchmaking now kept): approve the rest as-is?
7. **Discord bot:** you'll create the Discord application in the developer portal once (about 2 minutes; I'll write the steps). Name and avatar "Cabal"?
