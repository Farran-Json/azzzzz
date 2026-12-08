# AuthenticZ V28 — working build notes

Build date: 2 December 2026
Baseline: supplied `authenticz-v27-world-events.zip`

## Preserved from V27

- Existing AuthenticZ branding, map, PWA assets and mobile layout.
- Existing Home, Feeds, Map, Trader, Wallet, Factions, Bounties and Settings screens.
- Existing Discord OAuth/session flow, gamertag linking, wallet, faction endpoints, bounty functions and Nitrado ADM-log integration.
- Existing Netlify Functions and Blobs stores; V28 adds a separate `world-event-orders` store and `world-event-settings` store.

## Implemented in this V28 working build

- Replaced the old informational World Events catalogue with the three requested console-oriented purchase categories: Loot Airdrops, Zombie Hordes and Custom Gas Airdrops.
- Removed player-purchasable Airstrike and Military Convoy entries. The standard helicopter crash event is not offered as a paid player-purchase category.
- Added a loot tier selector: Standard, Military and Elite Black Market. Elite Black Market retains the agreed 20,000 AuthenticZ wallet price as its initial default; admins can change it.
- Added zombie count selection from 10 to a maximum of 200, in increments of 10.
- Added 10, 20, 30, 45 and 60 minute duration choices for zombie hordes and gas airdrops.
- Added admin-configurable wallet prices. Horde price formula: base price + a configured amount for each additional 10 zombies + a configured amount for each additional 10-minute duration step (rounded up for 45-minute events).
- Added server-side Discord-session authentication, Xbox gamertag requirement, wallet balance checks, purchase confirmation, and one purchase per event category per UK calendar day per player.
- Wallet deduction uses the existing ETag-based wallet update helper. Orders are stored separately with IDs, player details, event details, price, payment status, admin notes and status history.
- Added an admin-only World Events panel under More, with price configuration, category enable/disable, order queue and status controls.
- Refunds use an order ID recorded against the player's wallet to prevent duplicate credits if a refund operation needs retrying.
- Order states supported: Pending, Approved, Queued, Deploying, Deployed, Rejected, Refunded and Failed.
- Explicit confirmation text explains that purchase is not deployment. An order starts Pending; countdowns are not started at purchase time.

## Important limitations — not yet implemented or verified

- **No event is automatically spawned by this build.** Marking an order Deployed is an admin record only. The current Nitrado integration in V27 reads ADM logs; it does not establish that Xbox file writes or remote event spawning are supported.
- Zombie horde deployment and automatic despawn are not connected to the Xbox server. The selected duration is saved with the order for staff to carry out and record manually.
- Custom gas airdrop deployment is not connected. The official Central Economy XML includes contaminated-area event structures, but that does not prove arbitrary on-demand gas-zone creation is possible on a Nitrado Xbox server.
- Loot tier contents and all exact item classnames, attachments, magazine compatibility and cargo capacity have not been finalised. The official Bohemia `types.xml` is a baseline, not proof of your server's custom item availability. In particular, some requested display names need class-name confirmation before building deployable loot manifests.
- Discord notifications for event orders and a Discord channel picker are not wired up in this working build.
- Base detection, per-faction base alerts, player coordinate ingestion, central Discord channel management and the requested faction alert routing are not yet implemented.
- Killfeed/hitfeed/heatmap archival, weekly retention cleanup, hourly heatmap snapshots and long-term transaction history presentation are not yet implemented. Existing feed behavior remains unchanged.
- The full central Admin Portal described in the master V28 specification is not complete; this build adds the World Events admin panel only.
- No live Netlify, Discord, Nitrado or Xbox integration tests have been run. These require staging credentials and a staging deployment.

## Admin setup

1. Deploy this ZIP to a separate Netlify staging site, not the live AuthenticZ site.
2. Keep the existing required environment variables configured: `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `SESSION_SECRET`, `ADMIN_IDS`, and the existing Nitrado variables used by V27.
3. Sign in with a Discord account listed in `ADMIN_IDS`.
4. Open More → Admin Portal → World Events Administration.
5. Set prices for Standard and Military airdrops, zombie horde pricing and each gas duration. Elite Black Market defaults to 20,000 but should be reviewed.
6. Save settings. A category/option without a valid price cannot be purchased.
7. Place a low-cost test order on staging and verify wallet deduction, order history, admin status updates and refund behavior before any live use.

## Safety

- This build has not been published to the production website and does not change the live server.
- Do not enter Nitrado tokens or Discord webhook URLs into the website UI. Keep secrets in Netlify environment variables only.
- Back up Netlify Blobs before any production migration.
- The official XML repository is used as a structural reference only. Custom Xbox server XML should be compared before producing final server-side event files.

## V28.1 navigation and admin layout update
- Added a dedicated Factions button to the fixed bottom navigation so the faction directory is no longer buried in More.
- Removed the duplicate Factions shortcut from More.
- Reorganised the admin tools into one Admin Portal with internal sections for Overview, Players & Wallet, World Events, Factions, and Base Pings status.
- Moved wallet balance adjustment, balance lookup, admin gamertag unlink and Discord command registration out of the player Wallet page and into Admin Portal > Players & Wallet.
- Base Pings is explicitly marked NOT ACTIVE. The current Xbox/Nitrado integration does not ingest player coordinates and has no radius detection or faction Discord alert pipeline. The portal explains the missing dependencies rather than presenting a non-functional setup form.
- Added a client-side admin gate for the Admin Portal; existing API-side admin checks remain in place.
- Validation: browser JavaScript and all Netlify function/library modules pass Node syntax checks.


## V28 Base Ping + pricing update (2 Dec 2026)

- Added an Admin Portal Base Pings interface to create and manage faction-owned base zones.
- Each zone stores base name, owning faction, map X/Z coordinates, radius in metres and a selected Discord text channel.
- Added Discord guild channel discovery and test messages using a server-side Discord bot token.
- Added a scheduled Nitrado ADM PlayerList monitor. It compares player X/Z positions to each base radius, ignores the owning faction's listed members and leader, posts one alert on entry, suppresses repeats while inside, and alerts again after exit/re-entry.
- Added alert history and monitor status to the admin interface.
- PlayerList logs are snapshots approximately every five minutes; alerts are not instant and can miss a player who enters and leaves between snapshots. Nitrado PlayerList logging must be enabled and the server restarted.
- Set default gas pricing: 10m £20,000; 20m £35,000; 30m £50,000; 45m £70,000; 60m £90,000.
- Set zombie horde pricing at the same duration prices for 200 zombies; smaller hordes scale proportionally.
- Added public airdrop package previews; Standard and Military prices remain unset pending confirmation of their exact item manifests. Elite Black Market retains its £20,000 price and displays the previously requested premium package list.
- Xbox event deployment remains staff-assisted; the site records orders and does not claim to spawn the events automatically.

### New Netlify environment variables
- `DISCORD_BOT_TOKEN` — bot token for reading guild channels and sending base alerts.
- `DISCORD_GUILD_ID` — Discord server ID whose channels appear in the admin selector.

The Discord bot must be invited to the server with View Channels and Send Messages permissions. Never put the bot token in front-end code.
