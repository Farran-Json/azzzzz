# AuthenticZ Platform — deploy to Cloudflare (v29)

What this adds on top of v28.2: **admins log in with Discord, connect their own Nitrado server and Discord server, and
choose the channels for killfeed, hitfeed, online list and base pings.** Each server owner only ever sees their own data.

* Dashboard: `/platform`  ·  Public server page: `/s/<slug>`  ·  Your original AuthenticZ site and jobs are unchanged.

## 1. One-time Discord setup (Discord Developer Portal → your application)
1. **OAuth2 → Redirects**: add `https://<your-worker-host>/api/platform/auth/callback`
   (keep the existing `/api/auth/callback` one for the AuthenticZ wallet login).
2. **Bot**: make sure the bot exists and copy its token. No privileged intents are needed.
3. The dashboard shows an **Invite the bot** button (permissions: View Channel, Send Messages, Embed Links).

## 2. Deploy
```bash
npm test                                   # all checks should pass
npx wrangler login
npx wrangler d1 migrations apply authenticz --remote --config cloudflare/wrangler.toml   # applies 0004
# new secret: random, 32+ characters. Losing it means customers must re-enter their Nitrado tokens.
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
npx wrangler secret put CREDENTIAL_KEY --config cloudflare/wrangler.toml
# already set from v28 (needed by the platform too): DISCORD_CLIENT_SECRET, SESSION_SECRET, DISCORD_BOT_TOKEN
# variables: DISCORD_CLIENT_ID (required)   MAX_SERVERS_PER_TICK (optional, default 4)
npx wrangler deploy --config cloudflare/wrangler.toml
```
Check `/api/health` — it reports `platform: { discordLogin, bot, credentialKey }`; all three must be `true`.

## 3. Use it
Open `/platform` → Log in with Discord → create workspace → **Setup**: paste Nitrado token → invite bot, paste Discord server ID →
**Discord feeds**: pick channels, press *Send test* → **Base pings**: add bases.
For base pings, enable **Log Playerlist** in the Nitrado DayZ settings and restart the server.

## Limits you should know about
* **Cloudflare plan:** the job runs every minute. The free Workers plan allows 50 outbound requests and 10 ms CPU per run, which
  fits roughly 3–4 servers per minute. For more customers use Workers Paid and raise `MAX_SERVERS_PER_TICK`.
  Servers are processed oldest-first, so nobody is starved.
* Updates are about 1 minute behind the game; base pings depend on Nitrado's PlayerList snapshots (every few minutes).
* Not built yet: heatmaps/summary reports for other servers, bounties/wallet/trader for other servers, billing, logo upload (R2),
  custom domains, per-user rate limiting. Your own AuthenticZ wallet/factions/bounties still run as before.
* PlayStation log folder (`dayzps`) is assumed, PC must be typed in by the owner under Settings — verify with a real server.
* None of this has been run against live Discord/Nitrado. The automated tests use real SQLite with those two services mocked.
