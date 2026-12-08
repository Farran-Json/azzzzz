# AuthenticZ V28.2 — Cloudflare conversion status

## What has now been converted in source

- Replaced the `@netlify/blobs` runtime dependency with a request-scoped Cloudflare D1 compatibility adapter. The existing V28 store names and keys are retained (`wallet`, `factions`, `bounties`, `world-event-orders`, `world-event-settings`, `base-ping-config`, `base-ping-state`, `discord-reports`, `discord-live-reports`).
- Added Worker routing for the existing wallet/account/admin API, World Events API, Discord interactions endpoint and Nitrado feed endpoint.
- Converted the Nitrado feed from a Netlify CommonJS handler to a Worker `Request`/`Response` handler.
- Ported the four scheduled jobs into the Worker's `scheduled()` handler: earnings (10 minutes), base pings (1 minute), Discord live reports (1 minute), and Discord summary/heatmap reports (30 minutes).
- Removed the `@netlify/blobs` and `sharp` dependencies from the Cloudflare runtime path. The heatmap overlay is now generated as SVG because native `sharp` is not a Workers dependency; this still requires a real Discord attachment rendering test.
- Aligned `wrangler.toml` with the existing staging Worker `authenticz-c844`, D1 binding `db`, database `authenticz`, and static assets in `public/`.
- Kept the original V28 frontend assets and application source in the project. Production DNS has not been changed.

## Automated validation performed

Run `npm test` from the project root. Current checks cover JavaScript syntax, D1 store read/write/list/delete and optimistic concurrency, tenant helper behavior, Worker health, API routing, public faction reads, and World Events catalogue reads.

Latest local run: all checks passed — 2 tenant helper tests and 6 Worker route tests, plus the D1 store smoke test and syntax checks.

These are local automated tests with a D1 test double. They are not proof of live Discord, OAuth, Nitrado or production-data behavior.

## Still required before a safe staging cutover

1. Apply D1 migrations to the Cloudflare staging database.
2. Configure Worker secrets and variables. Never put tokens in source control.
3. Export the existing Netlify Blobs data and import it into D1; reconcile store counts, wallet balances, factions, bounties and event orders. This has not been done because no Netlify Blobs credentials/export were supplied to this runtime.
4. Verify Discord OAuth redirect URI and bot interactions against a real test Discord server.
5. Verify Nitrado feed, earnings, base-ping and Discord cron jobs against the real Xbox server.
6. Test faction flag image persistence. The current V28 implementation stores data URLs inside records; a scalable multi-customer release needs object storage (R2 or another approved store).
7. Complete the public multi-tenant product layer: registration, organisation membership, tenant-isolated player stores, encrypted per-customer Nitrado credentials, shared-bot guild installation, channel discovery/routing, and white-label branding. The current converted V28 API remains the first AuthenticZ tenant/single-server configuration; the schema foundation exists but the customer onboarding flow is not finished.
8. Complete end-to-end staging checks and obtain explicit approval before any production DNS or data cutover.

## Important

This is now a materially converted Cloudflare staging codebase, but it is **not yet a verified production replacement**. Do not switch production DNS or delete the Netlify project. The current Cloudflare Worker must have its D1 migrations and secrets configured before API routes can work. No live deployment or production data change was performed during this conversion.
