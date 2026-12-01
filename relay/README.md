# Cabal relay

Cabal's own Nostr relay. It's a small Cloudflare Worker with one SQLite Durable Object, built to fit **Cloudflare Workers Free ($0/month)**.

It stores **Cabal ring events only**: kinds 30078 and 78, tagged `t=cabal`. Everything else is refused, which keeps it tiny and useless to spammers.

- **Writes:** need NIP-42 AUTH as the event's own key (the ring's shared campaign key). The Cabal app does this automatically.
- **Reads:** open. Ring content is encrypted by the app, and template popularity needs the public tags.

## Deploy (about 5 minutes, once)

You need Node.js 20+ and your free Cloudflare account.

1. Install the relay's tools:

   ```bash
   cd relay
   npm install
   ```

2. Sign in to Cloudflare (opens your browser):

   ```bash
   npx wrangler login
   ```

3. Deploy:

   ```bash
   npx wrangler deploy
   ```

   The first time, Cloudflare asks you to pick a free `workers.dev` subdomain. When it finishes it prints the relay's address, like `https://cabal-relay.<your-subdomain>.workers.dev`.

4. Check it: open `https://cabal-relay.<your-subdomain>.workers.dev/health` in a browser. It should say `ok`.

5. Turn it on in the app: in `src/nostr.mjs`, set

   ```js
   export const CABAL_RELAY = "wss://cabal-relay.<your-subdomain>.workers.dev";
   ```

   Then bump `version.json` and merge. New rings will list this relay first, plus `wss://nos.lol` as a backup.

## Redeploy after changes

```bash
cd relay
npx wrangler deploy
```

## Run it locally

```bash
cd relay
npm install
npx wrangler dev --port 8787
```

The app's relay client accepts `ws://127.0.0.1:8787`.

## Free-tier limits and what happens at them

These are from Cloudflare's docs, Dec 2026:

- **Requests:** 100,000 Durable Object requests per day. Incoming WebSocket messages count at 20:1, and outgoing messages are free. One Cabal sync is about 1–2 requests.
- **Storage:** 5 GB total. Cabal events are small JSON.
- **Idle connections:** hibernate and cost nothing.

Over a limit, requests **fail until 00:00 UTC**. Nothing is billed, and rings keep working on their other relays. If Cabal ever outgrows the free tier, the Workers Paid plan is the upgrade.

## Files

- `src/core.mjs`: all policy and logic (pure; unit-tested in `tests/v80-relay.test.mjs`).
- `src/relay-do.mjs`: the Durable Object, holding the SQLite storage and the WebSockets (hibernation API).
- `src/worker.mjs`: routes. `/` is the relay (WebSocket) and its NIP-11 info document; `/health` is the health check.
- `wrangler.toml`: Worker and Durable Object config.

Signature checks reuse the app's own BIP-340 code (`src/nostr-schnorr.mjs`, verified against the official test vectors in `tests/v47-bip340-vectors.test.mjs`).
