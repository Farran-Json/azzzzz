# AuthenticZ V28 Cloudflare staging foundation

**Status: staging foundation only — not a complete V28 migration and not ready for production.**

This package is configured to match the Worker and D1 binding already visible in the owner's Cloudflare account:
- Worker: `authenticz-c844`
- D1 binding name: `db` (lowercase)
- D1 database: `authenticz`

It includes the existing V28 static website assets, a D1 compatibility store, initial D1 schema and multi-tenant schema, health/readiness endpoints, and a deliberately inactive Cron handler. The Worker accepts either `env.db` or `env.DB`, but the supplied Wrangler config uses the actual lowercase binding.

## Important: do not deploy this as the finished website

The V28 application still has nine Netlify Functions and Netlify Blobs dependencies. The Worker does not yet replace those APIs. Deploying this foundation alone would serve the static shell while wallet, login, trader, bounties, factions administration, base alerts, feeds, world events and scheduled tasks would not be fully operational.

## Checks available now

From this `cloudflare` directory, after installing Wrangler dependencies in a local development environment:

```sh
node tests/d1-store-smoke.mjs
node --test tests/tenant-helpers.test.mjs
```

## Migration gates before staging deployment

1. Port every V28 HTTP handler to Worker request/response and D1 bindings.
2. Replace Netlify Blobs access with the D1 compatibility adapter and test every store/key operation.
3. Implement a read-only Netlify Blobs export, then a controlled import with counts and hashes. Never guess or overwrite wallet balances.
4. Port scheduled earnings, base-ping monitoring, live Discord reporting and summary reporting to tenant-scoped Cron/Queue jobs.
5. Implement and test Discord OAuth, callback URL, interaction signature verification, bot permissions and per-tenant channel routing.
6. Implement tenant authentication, role enforcement, credential encryption and cross-tenant negative tests.
7. Test Nitrado access and all existing user-facing features against a staging tenant.
8. Obtain explicit approval before any production deployment, data cutover or DNS change.

Never put secret values in `wrangler.toml` or source files. Add only secrets required by the completed, tested code.
