# AuthenticZ v27 — Release notes

Build date: 1 December 2026

## What changed in this v27 working build

- Reorganised the bottom navigation into five primary areas: Home, Feeds, Map, Shop and More.
- Added a unified Feeds screen with Recent, Killfeed, Hitfeed and Online filters. It uses the existing `/api/feed` data and refresh cycle; it does not replace or rename the existing API.
- Grouped Factions, Wallet, Settings and Bounties under More.
- Grouped the existing Trader under Shop.
- Added the requested voluntary PayPal donation link: https://www.paypal.me/tyfarran
- Preserved the existing branding, logo, colour system, map asset, trader catalogue, wallet code, faction functions and existing Netlify functions.
- Updated package version metadata to 27.0.0.

## Not yet implemented — do not treat this as a completed master-spec release

These features require backend work, external configuration, or source files not present in the supplied v26 ZIP:

1. Nitrado PlayerList snapshot ingestion and private admin player-location storage/map.
2. Faction base zones, configurable radii, entry/exit state detection and private faction alerts.
3. Per-faction Discord channel selection and secure channel routing. The current source has the existing shared faction webhook arrangement only.
4. Event purchase records, player currency reservation/deduction/refunds, admin queue and order status workflow.
5. Automatic XML deployment. The existing Nitrado integration shown in this source reads ADM logs; it does not demonstrate XML upload/write capability.
6. DayZ Xbox XML-backed helicopter crash and ground supply-cache configurations. No XML source files were included.
7. Hourly heatmap snapshot refresh and weekly archive/retention job. The current feed endpoint polls and rebuilds from the latest ADM log; the v27 UI has not added an archive scheduler.
8. Full live integration tests against Netlify Blobs, Discord, Nitrado and the production site.

## Safety / deployment

- No production site was accessed or changed by this build.
- No production Netlify Blobs data was copied, changed or deleted.
- No Discord credentials, Nitrado credentials or webhook URLs have been added to source code.
- Existing API paths and Netlify functions have been retained.
- JavaScript syntax checks passed for the inline website script and all supplied `.js` / `.mjs` files.
- Syntax checks do not prove that live integrations or deployment workflows work.

## Required before a production release

- Back up the live Netlify Blobs stores and current deployment.
- Supply the relevant Xbox DayZ XML files.
- Verify Nitrado Xbox file write/upload support with the actual service/account.
- Configure and test Discord bot/webhook permissions and per-faction channel mapping.
- Implement and test the outstanding backend features above.
- Test authentication, admin authorization, wallet concurrency, faction CRUD, Discord notifications and feed parsing against a staging site.
- Obtain explicit owner approval before production deployment.

## Trader — World Events category update

- Added a third top-level Trader choice alongside Buy Items and Sell Items: **World Events**.
- Added World Events entries for Airstrike, Helicopter Crash, Supply Cache, Military Convoy and Airdrop, each with a short description.
- Buy and Sell catalogue navigation remains unchanged.
- World Events are currently an informational catalogue only. Event ordering, payment, admin approval and server deployment are not wired up yet; no event purchase is charged or falsely confirmed.
- JavaScript syntax checks passed after this update.
