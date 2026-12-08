# AuthenticZ urgent staging fixes — 6 December 2026

## Included

- Discord OAuth login now requests an interactive authorization flow instead of `prompt=none`, which can fail when Discord cannot silently authenticate the browser.
- Fixed the callback session-signing call so the configured `SESSION_SECRET` is passed into the HMAC signer. The callback can now issue a session cookie that the Cloudflare Worker can verify.
- Updated the Base Ping admin panel guidance to refer to Cloudflare Worker secrets/logs rather than Netlify.
- Added regression tests for OAuth redirect creation, state mismatch rejection, and successful callback session-cookie validation.

## Validation

`npm test` passes in this build:
- Worker syntax and all handler syntax checks
- D1 compatibility smoke test
- Tenant helper tests
- 10 Worker/API tests, including the new OAuth regression tests

## Important limits

- This is a staging code fix, not a live deployment. No Cloudflare Worker, DNS, or production settings were changed by creating this package.
- Real Discord authorization and real Nitrado/Discord API calls still need to be verified after deploying to the existing staging Worker.
- Online List requires a working Nitrado token/service and readable current ADM log.
- Base Pings require Nitrado PlayerList logging, a valid Discord bot token and guild ID, a configured base/faction/channel, and the Worker scheduled trigger to run. PlayerList snapshots are not instant; the existing code documents the delay.
- The public multi-tenant platform and customer data isolation are not complete. Do not onboard other server owners yet.
