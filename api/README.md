# cabal-api

A small Cloudflare Worker for Cabal, free plan. It is **separate from the relay**: the relay Worker is `cabal-relay`, and this one is `cabal-api`. Never rename this one to `cabal-relay`, or it will replace the relay.

It does two things:

- **`GET /tags?url=<Steam or itch link>`** returns the game's store tags, so ring setup can fill in tags for matchmaking. Steam tags come from Steam's official public store API, which needs no key; SteamSpy is the fallback. itch tags are read from the game's public page. Results are cached for 6 hours. Any site can call it from a browser (it only returns public store data), so moving the Cabal site never needs a redeploy here.
- **`POST /discord`** runs a Discord bot that answers slash commands. Nothing runs between commands.
  - `/tags link`: shows a game's tags.
  - `/webring add link [note]`, `/webring list`, `/webring remove link`: manage this server's game webring.
  - `/match link`: lists games in this server's webring that share tags with yours.

  The bot only answers commands someone typed. It never posts on its own and never pings anyone.

## 1. Deploy the tag lookup (5 minutes)

Run these on your own computer from the repo root. Node 20+ is needed.

```bash
cd api
```

```bash
npx wrangler login
```

```bash
npx wrangler deploy
```

Wrangler prints a URL such as `https://cabal-api.<you>.workers.dev`. Put it in `src/api.mjs`:

```js
export const CABAL_API = "https://cabal-api.<you>.workers.dev";
```

Then commit and push. Ring setup now shows **Get tags from my Steam/itch page**.

To check it's working, open `https://cabal-api.<you>.workers.dev/tags?url=https://store.steampowered.com/app/1145360/` in a browser.

## 2. Turn on the Discord bot (optional, 10 minutes)

1. Go to https://discord.com/developers/applications, click **New Application** and name it Cabal.
2. On the **General Information** page, copy the **Public Key** and the **Application ID**.
3. Create the storage and set the key:

   ```bash
   npx wrangler kv namespace create WEBRING
   ```

   Paste the `id` it prints into `wrangler.toml` and uncomment the `[[kv_namespaces]]` block. Then set the key:

   ```bash
   npx wrangler secret put DISCORD_PUBLIC_KEY
   ```

   Paste the Public Key when it asks. Then deploy again:

   ```bash
   npx wrangler deploy
   ```

4. Back in the Developer Portal, go to **General Information** and set **Interactions Endpoint URL** to `https://cabal-api.<you>.workers.dev/discord`. Click Save; Discord checks the URL straight away.
5. Go to **Bot**, then **Reset Token**, and copy the token. Then register the commands from the repo root. The token stays in your shell and is never saved:

   ```bash
   DISCORD_APP_ID=<application id> DISCORD_BOT_TOKEN=<token> node api/scripts/register-commands.mjs
   ```

6. Go to **Installation** and choose **Guild Install** with scope `applications.commands`. Open the install link and add the bot to your server. It needs no permissions beyond slash commands.

## Notes

- Free-plan limits are 100k requests a day and 1k KV writes a day. Only `/webring add` and `/webring remove` write.
- Discord webring **boards** (the live board message in #webring) don't need this Worker. They use a channel webhook from Cabal's Settings page.
- Tests: `npm test` from the repo root covers this Worker too (`tests/v80-api.test.mjs`).
- Steam's tag API was checked live on Dec 1 2026. The itch.io page format couldn't be checked from the build machine, so try `/tags` with an itch link after your first deploy.
