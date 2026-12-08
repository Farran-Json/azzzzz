# DayZ Chernarus XML reference checked for V28

Reference source: Bohemia Interactive's public DayZ Central Economy repository, `dayzOffline.chernarusplus`.

- Repository: https://github.com/BohemiaInteractive/DayZ-Central-Economy/tree/master/dayzOffline.chernarusplus
- `db/types.xml`: https://github.com/BohemiaInteractive/DayZ-Central-Economy/blob/master/dayzOffline.chernarusplus/db/types.xml
- `db/events.xml`: https://github.com/BohemiaInteractive/DayZ-Central-Economy/blob/master/dayzOffline.chernarusplus/db/events.xml
- `cfgeventspawns.xml`: https://github.com/BohemiaInteractive/DayZ-Central-Economy/blob/master/dayzOffline.chernarusplus/cfgeventspawns.xml
- Bohemia XML override documentation: https://community.bohemia.net/wiki/DayZ:Central_Economy_mission_files_modding

## Confirmed examples in the official baseline

The current public `types.xml` contains these exact type names:

- `M4A1`
- `FAL`
- `SVD` (not `VSD` in this baseline)
- `PlateCarrierVest`
- `NVGHeadstrap`
- `NVGoggles`
- `Plastic_Explosive`
- `ImprovisedExplosive`
- `M67Grenade`

## Important differences / unresolved names

- A direct search for `VSD` did not find that exact string in the current official `types.xml`; the corresponding baseline entry is `SVD`.
- `Mag_VSD_10Rnd` did not match the official baseline search. Magazine and ammo compatibility must be checked against the current official `cfgspawnabletypes.xml` / item definitions before an Elite manifest is generated.
- `IED` is a display name, not a matching exact type name in this baseline; `ImprovisedExplosive` is present.
- `CombatHelmet` did not match the official baseline search. The exact helmet class must be selected from the actual type list.

## Event structures

- `events.xml` includes `InfectedArmy` and related infected-group event definitions. The example `InfectedArmy` is a Central Economy player-position event with multiple infected child types and a configured maximum; it is not an arbitrary web API endpoint for spawning exactly N zombies at a selected coordinate on demand.
- `events.xml` includes `StaticContaminatedArea`, with a `ContaminatedArea_Dynamic` child and a configured lifetime. This establishes a supported XML event structure, not proof that a running Xbox server can create a new custom gas area immediately from a website request.
- `events.xml` includes `StaticHeliCrash`, which is the helicopter crash event in the standard mission configuration.
- `cfgeventspawns.xml` provides positions for static events such as `StaticHeliCrash`.

The XML files are reference material only. Do not upload them to a live Xbox server based on this report. Compare with the server's actual XML and verify Nitrado Xbox write/deployment capability first.
