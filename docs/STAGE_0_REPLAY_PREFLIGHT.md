# Stage 0 — replay proof of concept

**Status: in progress.** The supplied gameplay replay has been manually inspected at the PBDEMS2 container/protobuf level. The app now has a deeper Boon-based entity-field inventory, but Stage 0 is not complete until the native app runs the replay and ten values are checked against the in-game replay.

## What is implemented

- A dependency-free frontend regression suite uses Node's built-in test runner. It tests the production map projection/aspect-fit helpers, trusted map image URL rules, stale map-request generation guard, and replay snapshot timeline selection.
- Rust unit tests exercise compression signatures, raw/Zstandard/BZip2 decompression, decompressed-size boundaries, malformed/unsupported streams, sample interval rounding/fallback, and the entity-class filter.

- A top-down Deadlock game-map view, loaded from the community Deadlock API's current map image layers. The map image is not bundled into the repository. Anonymous player samples are projected using the map service's game-derived radius and the Deadlock world-to-minimap transform: left = (X + R) / (2R), top = (R - Y) / (2R). The app displays the asset version separately from the replay build number.

- Tauri v2 desktop shell with a TypeScript/Vite frontend.
- Native Tauri file-drop handling.
- Boon Rust parser pinned to boon-deadlock 0.21.0, which provides the modifier/Urn state helpers used for carrier tracking.
- Local parser preflight:
  - Opens raw .dem files and locally decompresses Zstandard- or BZip2-compressed replay downloads before verifying them. Compression is detected by file signature, independent of filename extension; decompressed output is limited to 2 GiB and held in a temporary local file.
  - Reads map/build metadata and replay duration.
  - Counts raw event names and reports event counts.
  - Streams entity snapshots and reports peak **active** entity counts by class.
  - Every 256 parser snapshots, samples currently active entities of relevant classes and resolves their decoded field paths and primitive value types using the class serializer.
- Samples anonymous player controller slots at approximately 30 Hz (replay tick-rate adapted), following hero-pawn/pawn handles and exposing candidate team, hero ID, full 3D world position (X/Y/Z), health, life-state, current-currency and spent-currency values in a local scrubber. Rust streams player snapshots in bounded batches of 100 via Tauri events; the frontend verifies all batches and assembles the timeline before playback. Z is retained for future height-aware rendering, but its ground-level reference and underground thresholds are not yet validated.
- Computes player sample times from the replay playback duration/tick count; positions combine Source 2 cell coordinates with in-cell offsets using Boon's world-position helper. Map markers interpolate between these denser samples; movement trails are incrementally cached so playback does not rebuild the entire history every display frame.
- Samples moving replay units and objectives at approximately 10 Hz, preserving identity (entity index + serial), team, X/Y/Z and optional health. Lane and neutral troopers are included, along with Guardian/Walker/Barracks-family objectives, Tier-3 shrine and Patron-core candidates, Mid-Boss and the Urn pickup. Map samples are streamed to the frontend in batches of 100 snapshots instead of being returned as one giant Tauri command response. Player and map timelines are both streamed this way so neither large timeline is serialized into the final command response. Fixed crates, statues, Sinner's Sacrifice locations and other interactables use versioned static map placements rather than being redundantly sampled at 10 Hz; active transient breakables, Rejuvenator pickups and Soul Bag drops remain in the dynamic stream. Tier-3/Barracks naming and team semantics remain candidates until compared with the installed replay. Breakable props and golden statues are tracked by entity index + serial. A PVS departure is only a candidate: the same lifetime reactivating later cancels it. Only terminal departures that never reactivate are emitted as destruction events, then matched to the nearest wooden-crate, metal-crate or golden-statue map placement for timestamped playback.
- Draws versioned static placements supplied by the Deadlock map-assets endpoint: wooden crates, tough crates, golden statues, Urn spawns/pads, healing-snack spawners, shops and additional interactables; neutral camps are also drawn from map metadata. The map metadata's `casino` camp kind is rendered as a Sinner's Sacrifice marker under its own layer toggle. Static and live layers have independent visibility controls.
- Detects a player carrying the Urn from Boon's Urn modifier-state transitions and marks that player's anonymous map marker with a gold Urn indicator when the required cached Boon data catalog is available. If the catalog is unavailable, the report marks carrier tracking as unavailable rather than guessing from proximity or an invisible pickup.
  - Unions legacy game-event key names without returning event values.
  - Emits progress updates.
- Zstandard and BZip2 signature detection independent of extension, with streaming decompression into a temporary local file. A 2 GiB decompressed-size limit protects local disk space.
- Privacy-aware output: the report contains no player names, Steam IDs, or raw event values. Boon decodes event payloads locally for schema inspection, but only event/key names and aggregate counts are copied into the report; decoded payload values are discarded. Player samples use anonymous numeric slots. Nothing is uploaded.
- Windows .ico and Linux/other .png Tauri app icons.
- Frontend regression tests, frontend typecheck/build, and Windows/Linux Rust compile and unit-test checks in GitHub Actions.

## Supplied replay findings

See STAGE_0_REPLAY_FINDINGS.md for the manual container and event inventory.

Confirmed from the uploaded file:

- PBDEMS2 Source 2 demo; uncompressed.
- Header map name: **start**.
- Build number: **10932**.
- Playback duration: **1730.015625 seconds** (about 28m 50s).
- Playback ticks: **110721**.
- Server tick interval: **0.015625 seconds** (64 ticks/second).
- The raw server session configuration reports gamemode = deathmatch. This is recorded as the internal value only; it has not been proven to map to the player-facing "Standard" mode label.
- The class catalogue contains candidates for player pawns/controllers, troopers, crates/breakables, health pickups, Soul Bags, bosses, idols/Rejuvenator pickups and a predatory statue. A class catalogue entry does not prove that the class spawned in this match.
- Legacy event keys include player_death and coordinate-named fields, but key names alone do not prove units, coordinate basis, or semantic reliability.

## What the app's field inventory means

The schema inventory samples field paths and primitive types. The separate player inspector outputs only numeric match-state values for anonymous slots so positions, health and currencies can be checked against the game. It never outputs player names, Steam IDs or raw event values, and nothing is sent off the PC.

The distinct-entity count means: unique entity slot + serial pairs where that field was seen at least once in the sampled, active snapshots. It is not a count of the full world population.

**Important PVS limitation:** Source 2 retains entities that leave the client's potentially visible set, marking them inactive. An inactive entity is not necessarily destroyed or absent from the world. The UI therefore counts only currently active entities, and lack of an active sample must not be interpreted as proof that an object does not exist. See the Boon/pbdems2 entity lifecycle guide.

## Data availability matrix

| Plan data | Evidence available now | Status |
|---|---|---|
| Map/build/duration | Header and file-info metadata manually decoded; app reads the same Boon metadata | Metadata confirmed for this replay; re-run app for its report |
| Game mode | Raw server configuration says deathmatch | Internal label confirmed; mapping to user-facing Standard requires in-game confirmation |
| 12 player identities / hero selection | Player controller index → anonymous slot mapping and hero-pawn handles are used by the inspector; hero ID is sampled from PlayerDataGlobal | Extraction implemented; compare slots/heroes with the game |
| Team | Pawn/controller team field paths are sampled | Extraction implemented; team mapping still needs in-game confirmation |
| Position (x/y) | Split cell + in-cell offsets are combined by Boon's world_position helper | Extraction implemented; coordinate-to-map transform and 5 moments still need validation |
| Health / max health / alive | Pawn health, max-health and life-state fields are sampled | Extraction implemented; compare at 10 known moments |
| Souls / unspent souls | Current and spent currency fields are sampled separately | Extraction implemented; confirm what the HUD exposes before deriving unspent souls |
| Neutral camps / Haunts | Candidate neutral class definitions exist in the class catalogue | Not validated |
| Wooden / Tough crates | Static map-entity positions plus terminal lifecycle events from CCitadel_BreakableProp | Terminal breakable events remove the nearest matching static box marker at the event timestamp; native replay comparison still required |
| Golden statues | Static golden_statues map entities plus CCitadel_Nano_Predatory_Statue lifecycle events | A terminal statue entity departure removes the nearest matching static statue marker at its replay timestamp; native replay comparison still required |
| Lane/neutral troopers | Live replay classes sampled at ~10 Hz | Map layer implemented; in-game coordinates/team values still need validation |
| Guardians / Walkers / shrines | Live replay objective classes sampled with team/health values | Map layer implemented; team and health semantics still need validation |
| Sinner's Sacrifice machines | Versioned static neutral-camp map metadata | Map layer implemented; live machine state is not represented |
| Soul Urn / carrier | World pickup sampled in the streamed dynamic-unit batches; carrier inferred from the Urn modifier state if the data catalog is available | Pickup marker and carrier badge implemented; catalog availability and carry timing still need runtime validation |
| Other fixed interactables | Versioned map entities, including shops, healing snacks, bells, bounce pads, ropes, veils, vents, teleporters and rift spawn points | Static map layer implemented; current per-match state is not represented |
| Healing Snacks | Health-pickup class definition exists | Not validated |
| Objectives / health | Boss/structure class definitions and boss damage/kill messages exist | Not validated |
| Troopers | Trooper class definitions exist | Not validated |
| Soul Urn / buff statues | Idol/Rejuvenator and statue-related class definitions exist | Not validated |
| Death events | 76 legacy player_death events in this replay; includes key names that appear to describe victim/attacker and victim coordinates | Event presence confirmed; key semantics and coordinates not validated |
| Damage / pickup / break events | Damage and Soul Bag pickup user-message types are present; breakable spawn/break behavior is not established | Partially observed; not validated |
| Static positions for intact breakables | Not built; PVS and breakable events may not expose all intact-object positions | Not validated |
| Map image / geometry rights | Not determined by replay parsing | Manual rights check required |

## What is still required to complete Stage 0

1. Run the new build on the supplied replay from the local desktop app.
2. Review the entity field inventory for player pawns/controllers, troopers, crates, breakables, health snacks, camps and objectives. The report lists paths and types but no raw values.
3. Identify the exact cell + offset fields for player world positions. Boon provides a helper that combines these coordinate components; do not use offset fields alone. Compare Z values for players on trooper lanes, elevated walkways and underground sections to establish a trustworthy local ground-height reference before using Z to toggle tunnel artwork or scale markers.
4. Identify and validate team, hero, health, max health, alive state, souls and unspent souls.
5. Compare wooden/tough crate and golden-statue positions and disappearance timestamps with the actual in-game replay. The inspector now tracks CCitadel_BreakableProp and CCitadel_Nano_Predatory_Statue entity lifetimes; a PVS departure is only considered terminal if the same entity index + serial never reactivates during the rest of the replay. The frontend removes only the nearest matching static box/statue marker within 256 world units, at that event timestamp. Confirm that this terminal-leave heuristic matches actual breaks in the supplied replay before calling it fully validated.
6. Validate team coloring for friendly/enemy shrines, Guardian/Walker positions, trooper positions and Sinner's Sacrifice machine positions. Verify the Urn carrier badge at pickup, while carrying, on drop and on delivery. Check the urn_tracking_available value; a missing Boon data catalog means carrier detection is unavailable for that scan.
7. Cross-check ten values at known moments against the in-game replay. Record timestamp, field, parser value, in-game value and pass/fail in a local test note. Keep the report private and do not commit player-identifying values.
8. Confirm whether deathmatch is the internal label for the user's reported Standard mode.
9. Verify rights for any Valve-derived map image or geometry. Do not copy game textures or extracted map art into the project without permission.
10. Only after these checks, propose the permanent, versioned replay snapshot/object/event data records for approval.

## Running locally

Requirements: Node.js 22+, Rust 1.88+, and the platform prerequisites for Tauri v2.

~~~sh
npm install
npm run tauri dev
~~~

Drag a raw .dem, Valve .dem.bz2, or .zst replay into the desktop window. Compression is detected from its contents. The map shows preloaded player positions, sampled live entities and versioned static map placements; its layer controls can hide props, troopers, objectives, the Urn, Sinner's Sacrifice machines and other interactables. Use the scrubber to compare the values with the in-game replay. It is not yet a claim that every planned data layer or state transition has been validated.

## Dependencies and compatibility

- Tauri v2 is the framework selected in the development plan.
- Boon is pinned exactly to 0.21.0. The parser is deliberately pinned so parsing behavior does not silently change on an update. This version also provides modifier-state helpers used to identify an Urn carrier.
- The parser version is deliberately pinned so parsing behavior does not silently change on an update.
- The app accepts uncompressed .dem files and detects/decompresses Zstandard and BZip2 streams locally, irrespective of filename extension. Decompressed output is capped at 2 GiB.
- The app does not upload the replay or its parsed data.

This is not a Stage 0 completion claim.


## Additional schema evidence from the supplied replay

Manual decoding of the replay's flattened serializer metadata found candidate fields for player health/max health/team/life state, controller-to-pawn and hero handles, hero ID, player gold/net worth, trooper/boss health, crate health/loot type, Soul Bag reward, and game-rules neutral-camp timer origins. The player pawn's body/skeleton serializer also defines cell coordinates and in-cell coordinate components. See [Stage 0 replay findings](STAGE_0_REPLAY_FINDINGS.md) for the complete class-by-class inventory.

**These are schema definitions, not verified live field values.** The app's sampled report must show them on active entities, and ten timestamped values must be compared with the game before any of these fields are marked supported.


## Map artwork rights — Valve content

The Steam Subscriber Agreement currently contains two relevant provisions:

- Section 2.D allows fan art that incorporates Valve game content to be used, reproduced, published, displayed and distributed, but **solely on a non-commercial basis**.
- Sections 2.C and 2.G cover Valve Developer Tools and general restrictions on reproducing, distributing, modifying or creating derivative works from Content and Services, subject to the Agreement's exceptions or Valve's prior written consent.

Official source: [Steam Subscriber Agreement](https://store.steampowered.com/subscriber_agreement/), especially sections 2.C, 2.D, 2.F and 2.G.

**Asset decision for Afterlock:** the current Stage 0 preview requests the actual top-down map image layers from the community Deadlock API at runtime; it does not bundle extracted images in the repository or installer. This still displays Valve-derived game artwork, so the API provider's terms and Valve's fan-art rules must be reviewed before public distribution. Do not describe the images or map geometry as MIT/CC0 or as Afterlock-owned. If the required rights are unclear, replace the runtime map art with an independently authored vector map or obtain written permission; obtain written permission before any commercial/monetized use. The screenshot supplied by the user is a visual reference, not a transfer of copyright in the underlying game map.

This policy summary is not legal advice. Before releasing an installer with Valve-derived map art, re-check the live agreement and any Deadlock-specific subscription terms.
