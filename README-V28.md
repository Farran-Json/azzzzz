# AuthenticZ V28 working build

This is the V28 continuation of the supplied AuthenticZ V27 website project.

Start with:
- `V28-RELEASE-NOTES.md` — what is implemented and what remains outstanding.
- `V28-SETUP.txt` — staging setup and test instructions.
- `V28-XML-REFERENCE.md` — official Bohemia XML references and item-name checks.

The project is a Netlify static site with serverless functions. Preserve the complete folder structure when deploying. Use a separate Netlify staging site first; do not overwrite the live site until the outstanding items are finished and tested.


### Base Ping setup
Base Pings are configured from More → Admin Portal → Base Pings. Add `DISCORD_BOT_TOKEN` and `DISCORD_GUILD_ID` to Netlify, invite the bot with View Channels and Send Messages permissions, then enable Log Playerlist in Nitrado Settings → General and restart the server. The monitor reads PlayerList positions from ADM logs, which Nitrado writes about every five minutes; alerts are therefore near-live rather than instant. See `V28-SETUP.txt` for the full steps and limits.
