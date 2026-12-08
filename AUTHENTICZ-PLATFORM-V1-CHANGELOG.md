# AuthenticZ Platform V1 — engineering foundation changes

Built from the V28.2 Cloudflare D1 adapter validated source.

## Added
- Multi-tenant D1 schema for organisations, memberships, managed servers, encrypted provider credential records, Discord guild connections, per-feature channel routing, white-label branding, audit logs and scheduled jobs.
- Tenant-scope helper primitives that require organisation context from a verified session and enforce role allow-lists.
- Public, non-sensitive platform architecture descriptor endpoint.
- Fail-closed placeholder for unfinished platform management APIs.
- Technical architecture, migration, security and acceptance-gate specification.
- Unit tests for tenant context and role checks.

## Verified
- `node --check cloudflare/src/index.js`
- `node --check cloudflare/src/lib/tenant.js`
- `npm test` (D1 compatibility smoke tests + tenant helper tests)

## Not yet implemented
The public SaaS is not production-ready. OAuth/session authentication, tenant onboarding, Discord guild installation and event delivery, Nitrado credential encryption and server operations, complete Netlify Functions port, data export/import, billing, and end-to-end staging acceptance tests remain to be implemented.

No production DNS, deployment, Nitrado configuration, or existing Netlify data was changed by this work.

## 2026-12-05 — Cloudflare account alignment (staging only)
- Matched Wrangler config to existing Worker `authenticz-c844` and lowercase D1 binding `db` for database `authenticz`.
- Added safe diagnostics for missing D1/static asset bindings.
- Added Worker smoke tests; all current automated tests pass.
- No deployment or production changes. V28 API migration and data migration remain incomplete.

## 2026-12-06 — Public/private product shell milestone
- Added a public marketing landing page with Discord login entry points.
- Moved the existing V28 dashboard behind Discord session detection; signed-out visitors no longer see or poll the server dashboard.
- Added signed-session enforcement to server-owned Worker API routes and regression tests.
- Restyled the authenticated workspace for desktop and mobile using the new charcoal/red platform design.
- Multi-tenant organisation/server isolation remains a separate required milestone; see `PUBLIC-PLATFORM-UI-MILESTONE.md`.
