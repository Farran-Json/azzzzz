# AuthenticZ — Master Instructions (read this first, every batch)

## 1. Goal
One shared AuthenticZ platform for DayZ Xbox server owners:
- One official AuthenticZ Discord bot, invited into each customer's Discord server.
- Server owners log into the website with Discord, connect their Nitrado server and configure features.
- Players use Discord commands only (no website account needed).
- Each customer has their own channels, settings and branding, and must never see another customer's data.

Source baseline: github.com/Farran-Json/az (single commit "Add files via upload", package.json version 29.0.0, built from V28.2).
Hosting target: Cloudflare Worker `authenticz-c844` + D1 database `authenticz` (binding `db`). Legacy V28 ran on Netlify Functions + Netlify Blobs. Domain: youratlasapp.co.uk (DNS NOT to be changed).

## 2. Hard rules (apply to every task)
1. Never change production DNS, delete the Netlify project, or write instructions that do so without the owner's explicit approval. Everything is staging.
2. Never put secrets/tokens in source, wrangler.toml, tests or docs. Secrets are Worker secrets.
3. Tenant scope (organisation_id / server_id) is derived from the authenticated session, NEVER from request body/query.
4. Preserve V28 behaviour and the existing store names/keys: wallet, factions, bounties, world-event-orders, world-event-settings, base-ping-config, base-ping-state, discord-reports, discord-live-reports.
5. Never guess or overwrite wallet balances during any data migration.
6. Keep changes inside your batch where possible. If a fix needs a file that is not in your batch, STOP and say which file/batch is needed instead of guessing its contents.
7. Return complete changed files (with their repo paths), not fragments, plus a short list of what changed and how to test it. Add/adjust tests for every behaviour change.

## 3. Architecture in one minute
- `cloudflare/src/index.js` — Worker entry: routing, health, `fetch()` and `scheduled()`.
- `cloudflare/src/lib/` — D1 key/value compatibility store (replaces @netlify/blobs), tenant helpers, runtime/http helpers.
- `cloudflare/src/platform/` — multi-tenant platform: `auth.js` (Discord OAuth + signed session cookie), `api.js` (/api/platform/*), `cron.js` (per-server killfeed/hitfeed/online list/base pings), `discord.js`, `nitrado.js`, `telemetry.js` (ADM/PlayerList parsing), `crypto.js` (credential encryption).
- `cloudflare/migrations/` — 0001 initial KV, 0002 indexes, 0003 multi-tenant schema (organisations, members, managed_servers, server_credentials, discord_channel_routes, branding, audit, jobs), 0004 runtime (adm_dir, tenant_server_state, tenant_bases).
- `netlify/` — ORIGINAL V28 functions (wallet, earn, discord, reports, base-ping, feed, world-events) and libs. The AuthenticZ-own server still uses this logic; the Cloudflare Worker has ported versions.
- `public/` — static frontend: `index.html` (V28 site, ~117 KB), `platform.html` (owner portal), `server.html` (public server page).

## 4. Current state
Working / confirmed (some still need end-to-end testing): Worker deployed, D1 connected, owner Discord login, bot responds to /usernamelink, Xbox gamertag linking, /balance and /pay, Nitrado PlayerList logging enabled, PlayerList parser corrected for full online snapshots, channel routing partly implemented.

IN PROGRESS — Configurable Discord feeds (Batch 02). Owners must control:
| Feature | Intended behaviour |
|---|---|
| Killfeed | immediate alerts OR grouped summaries |
| Hitfeed | immediate alerts OR grouped summaries |
| Online list | regularly refresh ONE Discord message |
| Heatmap | configurable image updates |
| Base pings | enable/disable intrusion alerts |
| Channels | separate channel per feature |

What exists today: `discord_channel_routes` (feature, channel_id, enabled) and `cron.js` `processFeeds()` which posts kills/hits immediately and edits one online message. What is MISSING: a per-feature settings model (mode immediate/grouped, group interval, online refresh interval, heatmap cadence), the API to read/write it, the portal UI, and cron logic that honours it. Any new migration must be 0005+ (never edit 0001–0004) and must be additive.

Known doc drift: `cloudflare/README.md` still describes an inactive cron handler; `CLOUDFLARE-MIGRATION-STATUS.md` and `URGENT-STAGING-FIXES-2026-12-06.md` are newer and correct. `index.js.before-platform-fix` and `feed.js.backup` are stale backups (Batch 07) — ignore unless diffing.

## 4b. Update (this build)
Configurable feeds are implemented (migration 0005, feed-settings.js, cron, API, portal). See FEED-SETTINGS-AND-GO-LIVE.md. Heatmap for platform tenants is still not implemented.

## 4c. Update (v31)
Discord commands (/usernamelink gamertag, /traderprices, /tradesell, /faction-*) and faction private role+channel with base pings are implemented for the V28 (AuthenticZ) server; see FEED-SETTINGS-AND-GO-LIVE.md. Platform (customer) workspaces do not have factions or these commands yet.

## 4d. Update (v32)
Public Discord replies, /events /buyevent /event-orders /event-status (shared lib netlify/lib/world-events.mjs), and the site Tools page are implemented. Event orders are still fulfilled by hand.

## 4e. Update (v33)
Admin control centre (Server Control, Heatmap, Builds), /serverstatus, and the pos=<X, north, height> coordinate fix are implemented. See FEED-SETTINGS-AND-GO-LIVE.md.

## 5. Remaining work (not yet finished/tested)
Wallet & economy · Trader · Bounties · Factions · Base protection · Heatmap (admin map + Discord kill heatmap; SVG now, needs real Discord attachment test) · World events (airdrops, hordes, gas, wallet purchases via Nitrado) · Netlify Blobs → D1 data export/import with count reconciliation · faction flag images → R2 (currently data URLs inside records) · multi-tenant onboarding (registration, membership, shared-bot guild install, channel discovery, white-label branding).

## 6. Batch map (each zip ≤ 20 files, includes this file + its own BATCH-README.md)
| Zip | Owns | Use it for |
|---|---|---|
| 01-worker-core-and-schema | Worker entry, lib/, auth, crypto, migrations, base tests, wrangler.toml | routing, sessions, OAuth, D1 store, schema, tenant isolation |
| 02-platform-api-feeds-portal | platform/api, cron, discord, nitrado, telemetry, platform tests, portal pages | CURRENT TASK: configurable feeds, owner portal, parser |
| 03-v28-wallet-economy-bounties | netlify wallet/earn/bounties libs + notes | wallet, trader, bounties, economy, porting to Worker |
| 04-v28-discord-nitrado-events | netlify discord/reports/base-ping/feed/world-events | Discord commands, reports/heatmap, base protection, world events |
| 05-frontend-v28-site | public/ site + assets | V28 website UI, mobile/desktop checks |
| 06-docs-deploy-history | all root docs, package.json, netlify.toml, platform plan | deploy steps, history, planning |
| 07-stale-backups | two old backups | diffing only |

Files appear in more than one zip on purpose, as read-only context. The "Owns" batch is where edits for that file should be made.

## 7. Test commands (Node, from repo root)
`npm test` = syntax checks + D1 store smoke + tenant helpers + worker smoke + platform tests. Tests use a D1 test double: they do NOT prove live Discord, OAuth or Nitrado behaviour.

## 8. Final launch checklist
Test every feature from website and Discord · customers cannot read each other's data (negative tests) · private Discord channel permissions · Nitrado connections and live feeds · wallet transactions and purchases · all V28 functionality preserved · mobile and desktop · explicit owner approval before any DNS/production change.
