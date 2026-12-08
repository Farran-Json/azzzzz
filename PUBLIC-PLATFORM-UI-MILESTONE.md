# AuthenticZ Public Platform UI — Milestone 1

## Included in this build
- Replaced the public-facing server dashboard with a product landing page.
- Added Discord sign-in calls to action.
- The existing V28 workspace is hidden until `/api/me` confirms a valid Discord session.
- Feed polling and the private dashboard are not started for signed-out visitors.
- Added a wider desktop workspace layout, left navigation, compact top bar, and responsive mobile navigation.
- Changed the workspace visual system to charcoal/black with red accents while retaining the existing V28 feature code.
- Added Worker-side signed-session checks for server feed, player ranking, bounties, factions, server status, world events, and admin APIs.
- Added Worker tests proving protected routes reject visitors and accept a valid signed Discord session.

## Verification
`npm test` passes, including Worker syntax, existing handler syntax, D1 compatibility tests, tenant helper tests, and Worker route tests.

## Important: multi-tenant backend is not yet complete
This is the first public/private product-shell milestone, not a production-ready SaaS release. The existing V28 handlers still use shared legacy stores and the existing AuthenticZ server configuration. The D1 organisation/server tables and tenant helper exist, but customer onboarding, organisation membership resolution, per-organisation data-store isolation, per-customer Discord routing, and per-customer Nitrado credentials are not yet wired through every V28 feature.

Do not invite other server owners to use this staging build yet, and do not deploy it to the production domain. The next engineering milestone is to connect Discord identities to organisations and managed servers, then enforce that organisation scope in every server-owned read/write before enabling multiple customers.

## Safety
- No production DNS or deployment changes were made.
- Existing V28 source and feature handlers were retained.
- No secrets or credentials were added to source files.
