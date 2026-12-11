# V41 Combat Intelligence Refresh

This branch expands the existing ADM-derived combat telemetry without changing Nitrado credentials, Discord OAuth, wallet balances, factions, bounties, or tenant configuration.

## Combat event detail

Kill events now retain the victim and killer identifiers, victim and killer coordinates when present in the ADM line, weapon, distance, PvP flag, and death cause. Hit events now retain attacker and victim identifiers and coordinates, body part, damage, ammunition, weapon, and distance.

The dashboard killfeed and hitfeed display the extra details when the server log supplies them. The public combat data also includes player summaries: kills, deaths, K/D, hits dealt/taken, and most-used weapon. A Players view has been added to the Feeds area with a name filter.

Discord killfeed and hitfeed messages now include available coordinates and combat detail.

## Data limitations

- DayZ ADM logs only contain the information the server is configured to record. Missing weapon, distance, ammunition, or coordinates remain blank; the UI must not invent them.
- Coordinates are displayed as in-game X/Z values. A named Chernarus landmark requires a verified map-coordinate dataset and is not guessed.
- K/D and weapon totals are calculated from the ADM content currently available to the parser, not a guaranteed lifetime database.
- Accuracy is intentionally not calculated: the current log feed does not provide a reliable shots-fired denominator.
- The time in an ADM line is HH:MM:SS. A full calendar timestamp needs the ADM filename/date to be carried through the ingest pipeline.

## Verification / deployment

This is a feature branch only. It has not been deployed to Cloudflare or merged into main. Before deployment, run the full test suite and verify the actual checked-out project layout. The current repository package scripts reference Cloudflare and Netlify paths; confirm those paths exist in the build checkout before treating the branch as deployable.
