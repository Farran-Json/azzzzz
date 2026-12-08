# AuthenticZ Public DayZ Management Platform — Technical Plan V1

## Confirmed product decisions
- Hosting: Cloudflare.
- Distribution: public multi-tenant SaaS foundation.
- Discord: one shared official AuthenticZ Discord application/bot, invited to each customer's guild.
- Branding: white-label dashboard settings per organisation.
- Billing: deliberately deferred until the product is stable.
- First tenant: the existing AuthenticZ community/server.
- Compatibility: preserve V28 functionality and all existing data; migrate in place by export/import, never destructive replacement.
- Production safety: no production DNS changes, live deployment, credential revocation, or destructive migration without explicit owner approval.

## Current source baseline
Source used: `authenticz-v28-2-cloudflare-d1-adapter-validated.zip` (V28.2).
The source contains the original Netlify Functions, V28 public site, a Cloudflare Worker staging shell, a D1 compatibility key/value store, two initial D1 migrations, and a D1 store smoke test.

The Worker explicitly reports `applicationMigration: not complete`. Existing application handlers still depend on Netlify Blobs and Netlify-specific runtime APIs. The D1 adapter smoke test is not proof that the whole application has migrated. Keep the Netlify deployment/source intact until a full staging migration is proven.

## Target architecture
- Cloudflare Workers: public API, authentication/session validation, tenant-aware application services.
- Cloudflare D1: organisations, members, managed servers, Discord routing, branding, audit trail, job metadata, and V28 compatibility key/value records.
- Cloudflare R2: logos, generated heatmaps, exports, and retained backup artefacts.
- Cloudflare Queues: retryable asynchronous work such as feed processing, Discord delivery, and server operations.
- Cron Triggers: polling/scheduled tasks, with per-tenant schedules stored in D1 and bounded execution.
- Discord: shared bot token held only as a Worker secret; guild/channel routing stored per organisation. A guild may be linked to only one organisation at a time unless an explicit multi-workspace design is later adopted.
- Nitrado: credentials encrypted at rest with a versioned encryption key; never expose raw credentials to the browser or logs.

## Tenant security rules
1. Resolve organisation scope from a verified session and membership record, never from a caller-supplied organisation ID alone.
2. Apply organisation scope to every customer-owned read and write.
3. Enforce roles: owner, admin, moderator, viewer.
4. Encrypt provider credentials; support rotation and revoke flows.
5. Record sensitive changes in an append-only audit log.
6. Rate-limit customer APIs and Discord interactions.
7. Verify Discord interaction signatures and OAuth state before accepting requests.
8. Fail closed until authentication and tenant checks are implemented.

## V28 compatibility and migration
- Keep `az_kv` as a compatibility layer for the existing Netlify Blobs store/key model during the transition.
- Build a read-only export from Netlify Blobs, produce a manifest with store/key counts and hashes, then import into D1 in batches.
- Reconcile counts and hashes before enabling writes against D1.
- Preserve player IDs, wallet balances, transaction history, faction membership, bounties, trader data, event orders/settings, base-ping configuration/state, and Discord settings.
- Port handlers incrementally; do not switch all routes in one cutover.
- Keep a rollback path to the unchanged Netlify deployment until the Cloudflare staging release passes acceptance tests.

## Feature workstreams
1. Platform identity: organisations, invitations, membership, roles, onboarding.
2. Server connections: Nitrado service discovery, encrypted credentials, connection health, safe config snapshots and restore.
3. Discord: shared bot, guild installation, channel discovery, per-feature routing, slash commands, delivery retries.
4. Telemetry: ADM log ingestion, online history, killfeed, hitfeed, heatmaps, retention and rate limits.
5. Server controls: raid schedules, base/container damage settings, restart coordination, config diff, approval gates and audit trail.
6. Community: factions, territory, base alerts, bounties, wallet, trader, world events.
7. White-label: logo, brand name, colours, theme, public status page and optional custom domain.
8. Platform operations: super-admin, tenant suspension, health, usage, error monitoring and support tooling.
9. Billing: explicitly out of scope for initial stable release; add plan entitlements and payment provider later without changing tenant ownership model.

## Immediate engineering sequence
1. Finish a source-level inventory of every Netlify Function, Blobs store/key, auth flow, scheduled function, Discord interaction and Nitrado operation.
2. Add and test multi-tenant schema (migration 0003).
3. Port authentication and session handling, then tenant membership checks.
4. Port one vertical slice at a time, beginning with health/admin read-only and then feeds; add automated tests for tenant isolation.
5. Implement encrypted Nitrado credential storage and a read-only connection test before any write operation.
6. Implement Discord guild installation and per-tenant routing.
7. Implement export/import and verify all existing V28 data.
8. Run full staging acceptance tests using AuthenticZ as the first tenant.
9. Obtain explicit approval before production deployment or DNS changes.

## Acceptance gates
- Existing V28 account login and admin access work in staging.
- Wallet balances and transaction histories match the source export.
- Factions, bounties, trader, event and base-ping records reconcile.
- No tenant can read or modify another tenant's records (automated negative tests).
- Discord events route only to the configured guild/channel for that tenant.
- Nitrado credentials never appear in client responses, logs or audit metadata.
- Raid schedule writes are disabled until config backup, diff preview, restart behaviour and rollback are tested on the Xbox server.
- Production DNS and existing live hosting remain unchanged until owner approval.

## Current implementation status
This package adds the first multi-tenant D1 schema and tenant-scope helper primitives. It does **not** claim that customer onboarding, OAuth, Discord operations, Nitrado writes, the V28 application migration, or the public SaaS product are complete. The Worker intentionally fails closed for unfinished management endpoints.
