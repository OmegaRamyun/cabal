// Register the bot's slash commands with Discord (run once, and again after
// changing COMMANDS). Run it on your own computer:
//   DISCORD_APP_ID=... DISCORD_BOT_TOKEN=... node api/scripts/register-commands.mjs
// The token is read from your shell only; it's never saved anywhere.
import { COMMANDS } from "../src/bot.js";

const app = process.env.DISCORD_APP_ID, token = process.env.DISCORD_BOT_TOKEN;
if (!app || !token) {
  console.error("Set DISCORD_APP_ID and DISCORD_BOT_TOKEN (Discord Developer Portal → your app).");
  process.exit(1);
}
const res = await fetch(`https://discord.com/api/v10/applications/${app}/commands`, {
  method: "PUT",
  headers: { "content-type": "application/json", authorization: `Bot ${token}` },
  body: JSON.stringify(COMMANDS),
});
console.log(res.ok ? `Registered ${COMMANDS.length} commands.` : `Discord said ${res.status}: ${await res.text()}`);
