# cabal-api

A small Cloudflare Worker for Cabal, free plan. It is **separate from the relay**: the relay Worker is `cabal-relay`, and this one is `cabal-api`. Never rename this one to `cabal-relay`, or it will replace the relay.

It does two things:

- **`GET /tags?url=<Steam or itch link>`** returns the game's store tags, so ring setup can fill in tags for matchmaking. Steam tags come from Steam's official public store API, which needs no key; SteamSpy is the fallback. itch tags are read from the game's public page. Results are cached for 6 hours. Any site can call it from a browser (it only returns public store data), so moving the Cabal site never needs a redeploy here.
- **`/bridge/*`** connects rings to Discord. When a member adds a post in Cabal:
  - **Ring pings:** the ring's private Discord channel, set by its creator, gets "Jo posted about X. If you like it, share it in your own words."
  - **#webring feeds:** every member can connect their own server's #webring channel. Posts marked **Showcase** appear in every connected channel as the post itself (X links go through fixupx.com so Discord shows the tweet), so each community sees a curated feed of similar games.

  Webhook links live on this Worker only. Requests from the app are signed with the ring's and members' keys.

## 1. Deploy the tag lookup (5 minutes)

> **Always pass `-c wrangler.toml`** (as below) when running Wrangler in `api/`. The repo root also has a `wrangler.jsonc` (the Cabal website), and recent Wrangler versions can pick that one up instead, which would deploy or configure the website rather than this API. From the repo root you can also run `npm run deploy:api`.

Run these on your own computer from the repo root. Node 20+ is needed.

```bash
cd api
```

```bash
npx wrangler login
```

```bash
npx wrangler deploy -c wrangler.toml
```

Wrangler prints a URL such as `https://cabal-api.<you>.workers.dev`. Put it in `src/api.mjs`:

```js
export const CABAL_API = "https://cabal-api.<you>.workers.dev";
```

Then commit and push. Ring setup now shows **Get tags from my Steam/itch page**.

To check it's working, open `https://cabal-api.<you>.workers.dev/tags?url=https://store.steampowered.com/app/1145360/` in a browser.

## 2. Turn on Discord (ring pings and #webring feeds)

Create the storage once:

```bash
npx wrangler kv namespace create BRIDGE -c wrangler.toml
```

Paste the `id` it prints into `wrangler.toml`, uncomment the `BRIDGE` block, and deploy:

```bash
npx wrangler deploy -c wrangler.toml
```

That's all. The ring's creator registers the ring automatically by opening its page. Then, on the ring page under **Discord**:

- Anyone in the ring can connect **their own server's #webring channel** with a channel webhook (channel settings → Integrations → Webhooks → New Webhook → Copy Webhook URL).
- The creator can also connect a private **ring pings** channel for the ring's developers.

**How it stays safe:**

- Registering a ring needs the ring's own key, and after that only the creator can change the ring's settings.
- Each member can only add or remove their own #webring channel.
- A post must be announced by a key on the ring's member list. Each key is locked to the first name it used. When the creator removes someone, their key can't announce any more and their #webring channel is dropped.
- The Worker writes every message itself, from fixed fields: a name, a short text, an https link. It never pings anyone, sends each post once, and allows at most 30 posts per ring per hour.
- Up to 20 #webring channels per ring.

## Notes

- Free-plan limits are 100k requests a day and 1k KV writes a day. KV is written only when a ring is registered or its settings, members or #webring channels change, and the first time each member announces; announcing a post itself writes nothing.
- Tests: `npm test` from the repo root covers this Worker too (`tests/v80-api.test.mjs`).
- Steam's tag API was checked live on Dec 1 2026. The itch.io page format couldn't be checked from the build machine, so try `/tags` with an itch link after your first deploy.
