# AuthenticZ — staging deployment steps (do not change production DNS)

The project is configured for the existing Worker `authenticz-c844` and D1 database `authenticz`.

## Prerequisites

- Node.js and npm installed on your computer.
- Cloudflare Wrangler CLI (`npx wrangler`).
- Cloudflare account access for the existing staging Worker and D1 database.

## 1. Validate locally

From this project directory:

```bash
npm test
```

## 2. Log in to Cloudflare

```bash
npx wrangler login
```

## 3. Apply D1 migrations to staging

```bash
npx wrangler d1 migrations apply authenticz --remote --config cloudflare/wrangler.toml
```

This creates the compatibility store and the initial organisation/platform tables. Do not run against a production database unless its identity has been checked first.

## 4. Add secrets to the staging Worker

Run each command and paste the value only when Wrangler prompts. Do not put secret values in this file or commit them.

```bash
npx wrangler secret put DISCORD_CLIENT_SECRET --config cloudflare/wrangler.toml
npx wrangler secret put SESSION_SECRET --config cloudflare/wrangler.toml
npx wrangler secret put DISCORD_BOT_TOKEN --config cloudflare/wrangler.toml
npx wrangler secret put DISCORD_PUBLIC_KEY --config cloudflare/wrangler.toml
npx wrangler secret put NITRADO_TOKEN --config cloudflare/wrangler.toml
```

Set non-secret Worker variables in the Cloudflare dashboard or Wrangler configuration as appropriate:

- `DISCORD_CLIENT_ID`
- `ADMIN_IDS`
- `DISCORD_GUILD_ID`
- `SERVICE_ID` (optional if Nitrado can identify the game server)
- `ADM_DIR` (optional; defaults to the Nitrado DayZ Xbox config directory)
- `SITE_URL` (the staging Worker URL while testing)
- `DISCORD_WEBHOOK_ONLINE`, `DISCORD_WEBHOOK_KILLFEED`, `DISCORD_WEBHOOK_HITFEED`, `DISCORD_WEBHOOK_HEATMAP`, `DISCORD_WEBHOOK_BOUNTIES`, `DISCORD_WEBHOOK_FACTIONS`

Webhook URLs are credentials; treat them as secrets even if configured as variables.

## 5. Deploy only to the staging Worker

```bash
npx wrangler deploy --config cloudflare/wrangler.toml
```

This publishes to the Worker name in the config (`authenticz-c844`). It does not change `youratlasapp.co.uk` DNS. Do not attach the production custom domain during this test.

## 6. Smoke-check

Open:

- `/api/health`
- `/api/status`
- `/api/factions`
- `/api/world-events`
- `/api/feed`

The feed needs the Nitrado token. Discord login needs the Discord client ID/secret and the OAuth redirect URI registered as `https://<staging-worker-host>/api/auth/callback`.

## Data migration warning

The existing Netlify Blobs records have **not** been exported or imported. A successful staging deploy does not mean accounts, balances, factions, bounties or orders have migrated. Do not point the production domain at this Worker until an export/import and record-by-record reconciliation have been completed.
