# Stage 0 — replay proof of concept

**Status: in progress.** The supplied gameplay replay has been manually inspected at the PBDEMS2 container/protobuf level. The app now has a deeper Boon-based entity-field inventory, but Stage 0 is not complete until the native app runs the replay and ten values are checked against the in-game replay.

## What is implemented

- A dependency-free frontend regression suite uses Node's built-in test runner. It tests the production map projection/aspect-fit helpers, trusted map image URL rules, stale map-request generation guard, and replay snapshot timeline selection.
- Rust unit tests exercise compression signatures, raw/Zstandard/BZip2 decompression, decompressed-size boundaries, malformed/unsupported streams, sample interval rounding/fallback, and the entity-class filter.

- A top-down Deadlock game-map view, loaded from the community Deadlock API's latest available versioned map image layers. The map image is not bundled into the repository. Anonymous player samples are projected using the map service's radius and world-to-minimap transform: left = (X + R) / (2R), top = (R - Y) / (2R). The replay header build number is displayed separately and is never assumed to be the same identifier as the map API's client-version number.

- Tauri v2 desktop shell with a TypeScript/Vite frontend.
- Native Tauri file-drop handling.
- Boon Rust parser pinned to boon-deadlock 0.21.0, which provides the modifier/Urn state helpers used for carrier tracking.
- Local parser preflight:
  - Opens raw .dem files and locally decompresses Zstandard- or BZip2-compressed replay downloads before verifying them. Compression is detected by file signature, independent of filename extension; decompressed output is limited to 2 GiB and held in a temporary local file.
  - Reads map/build metadata and replay duration.
  - Counts raw event names and reports event counts.
  - Streams entity snapshots and reports peak **active** entity counts by class.
  - Every 256 parser snapshots, samples currently active entities of relevant classes and resolves their decoded field paths and primitive value types using the class serializer.
- Samples anonymous player controller slots at approximately 30 Hz (replay tick-rate adapted), following hero-pawn/pawn handles and exposing team, hero ID, full 3D world position (X/Y/Z), health, life-state, current-currency and spent-currency values in the local scrubber/table. Rust streams player snapshots in bounded batches of 100 via Tauri events; the frontend verifies all batches and assembles the timeline before playback. Player markers show health bars and bounded relative-size cues derived from the lower-decile sampled Z value. The Z baseline is not a calibrated ground/floor height and is not used to auto-select tunnels.
- Computes player sample times from the replay playback duration/tick count; positions combine Source 2 cell coordinates with in-cell offsets using Boon's world-position helper. Map markers interpolate between these denser samples; movement trails are incrementally cached and can be set from 0 seconds through the whole match.
- Samples moving replay units, objectives and match-state objects at approximately 10 Hz, preserving entity index + serial, team, X/Y/Z and optional health. The timeline includes lane/neutral troopers, Guardian/Walker/Barracks-family objectives, shrines, Patron-core candidates, Mid-Boss, Soul Urn, health pickups, Soul Bags, Rejuvenator pickups, breakable crates/statues and live Sinner's Sacrifice entities when present. Objective/machine/player map icons show health bars when both current and maximum health are available. Map samples are streamed in bounded batches of 100. Game-rules neutral-camp timer vectors and the scalar Mid-Boss respawn clock are sampled with replay game time; countdown badges pause when replay game time pauses. Data availability varies by replay and serializer. Static map positions continue to come from versioned map assets for fixed interactables; crate, breakable and statue markers are drawn only from replay entities while their recorded lifetimes exist. LeftPvs alone is never treated as destruction; entity-slot replacements are excluded.
- Draws versioned static placements supplied by the Deadlock map-assets endpoint: Urn spawns/pads, healing-snack spawners, shops, base sentries, bells, bounce pads, bridge buffs, climb ropes, cosmic veils, steam vents, teleporters and unstable rifts. Wooden/tough crate placements are retained only to classify live entities as wood or metal; they are not drawn as unconditional map props. Static neutral camps are labelled by map-provided tier; `casino` camps are shown as Sinner's Sacrifice locations. Independent toggles exist for props, troopers, objectives, camps, pickups, Urn, Sinner's Sacrifice, deaths, shops and other interactables. The mid-map tunnel and rat-tunnel art overlays can be toggled manually; no unverified automatic floor detection is claimed.
- Detects a player carrying the Urn from Boon's Urn modifier-state transitions and marks that player's anonymous map marker with a gold Urn indicator when the required cached Boon data catalog is available. If the catalog is unavailable, the report marks carrier tracking as unavailable rather than guessing from proximity or an invisible pickup.
  - Unions legacy game-event key names without returning event values.
  - Emits progress updates.
- Zstandard and BZip2 signature detection independent of extension, with streaming decompression into a temporary local file. A 2 GiB decompressed-size limit protects local disk space.
- Privacy-aware output: the report contains no player names or Steam IDs. Legacy player_death events contribute only victim X/Y/Z coordinates, after which the frontend filters coordinates that do not agree with a nearby sampled player position. No victim/attacker identifiers, weapon fields or other event values are copied. Other event payload values are discarded. Player samples use anonymous numeric slots. Nothing is uploaded.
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

**Important PVS limitation:** Source 2 retains entities that leave the client's potentially visible set, marking them inactive. An inactive entity is not necessarily destroyed or absent from the world. Map/player timelines preserve the last decoded coordinates and render those samples as faded "last seen" markers while the entity remains in Boon's container. These stale markers are not live positions and do not move after the last update. A missing/deleted entity is handled separately; a PVS departure alone is never used as proof of destruction. This preserves the last known location, but it cannot reveal movement that happened outside the recorded PVS. See the Boon/pbdems2 entity lifecycle guide.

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
| Neutral camps / Haunts | Static camp positions and size tiers from versioned map metadata; game-rules timer origin/next-spawn vectors where decoded | Positions and timer overlays implemented; actual camp indexing/countdown alignment needs replay validation |
| Wooden / Tough crates | CItemCrate/CCitadel_BreakableProp health and lifecycle tracking, with versioned placements used only for wood/metal classification | Markers appear from replay entities and disappear on confirmed zero health or Deleted; verify classification and timing in the replay |
| Golden statues | CCitadel_Nano_Predatory_Statue lifecycle tracking | Markers appear from replay entities and disappear on confirmed zero health or Deleted; pickup/break semantics and timing still need replay validation |
| Lane/neutral troopers | Live replay classes sampled at ~10 Hz | Map layer implemented; in-game coordinates/team values still need validation |
| Guardians / Walkers / shrines | Live replay objective classes sampled with team/health values | Map layer implemented; team and health semantics still need validation |
| Sinner's Sacrifice machines | Static casino camp placement plus dynamic machine class when present | Live position/health stream and static fallback are displayed; machine state/health semantics need validation |
| Soul Urn / carrier | World pickup sampled in the streamed dynamic-unit batches; carrier inferred from the Urn modifier state if the data catalog is available | Pickup marker and carrier badge implemented; catalog availability and carry timing still need runtime validation |
| Shops | Versioned map placements, shown with their own map layer and shop symbol | Shop locations render; player purchase identities are not established by the current replay schema |
| Player purchases | Current and spent currency values are sampled, but no verified item-purchase event or per-player item inventory is decoded | Item names/icons cannot be assigned reliably from the available replay data |
| Healing Snacks | Static healing-snack spawn placements plus active CCitadel_Pickup_Health entities | Spawn and active pickup markers are shown separately; collected/respawn transitions need replay validation |
| Objectives / health | Live health/max-health fields for sampled objectives, plus team-coloured objective markers | Health bars and available health values are rendered; objective class/team/health mappings need in-game comparison |
| Troopers | Trooper class definitions exist | Not validated |
| Soul Urn / buff statues | Idol/Rejuvenator and statue-related class definitions exist | Not validated |
| Death events | 76 legacy player_death events in the supplied replay; victim_x/y/z are copied without player IDs | Timestamped X markers appear only when coordinates are near a sampled player; coordinate basis/accuracy still need replay validation |
| Damage / pickup / break events | Damage and Soul Bag pickup user-message types are present; breakable spawn/break behavior is not established | Partially observed; not validated |
| Static positions for intact breakables | Versioned placements provide crate type/location hints; replay entity lifetimes decide whether markers appear | Unspawned map placements stay hidden; matching and timing still need in-game comparison |
| Map image / geometry rights | Not determined by replay parsing | Manual rights check required |

## What is still required to complete Stage 0

1. Run the new build on the supplied replay from the local desktop app.
2. Review the entity field inventory for player pawns/controllers, troopers, crates, breakables, health snacks, camps and objectives. The report lists paths and types but no raw values.
3. Compare player X/Y/Z with known positions. The app combines Source 2 cell + offset fields and shows Z in the player table. Marker size provides only a bounded relative-height cue; establish a ground-height reference before using Z to identify floors. Tunnel overlays currently have manual toggles.
4. Identify and validate team, hero, health, max health, alive state, souls and unspent souls.
5. Compare wooden/tough crate and golden-statue positions and disappearance timestamps with the actual replay. The inspector removes markers on a confirmed zero-health observation or Boon's Deleted lifecycle event. LeftPvs alone is explicitly ignored, and same-index serial replacement is excluded. Confirm class-to-marker matching and exact event timestamps against the game.
6. Validate team coloring, live objective health bars, health pickups, Soul Bags, Rejuvenator pickups, Sinner's Sacrifice live markers and the Urn carrier badge. Check `camp_timer_data_available` and `urn_tracking_available`; a missing catalog/serializer means the related overlay is unavailable rather than guessed.
7. Cross-check player-death X markers and camp/Mid-Boss countdowns at known times. Record timestamp, parser value, in-game value and pass/fail in a local test note. Keep the report private and do not commit player-identifying values.
8. Confirm whether deathmatch is the internal label for the user's reported Standard mode.
9. Verify rights for any Valve-derived map image or geometry. Do not copy game textures or extracted map art into the project without permission.
10. Only after these checks, propose the permanent, versioned replay snapshot/object/event data records for approval.

## Running locally

Requirements: Node.js 22+, Rust 1.88+, and the platform prerequisites for Tauri v2.

~~~sh
npm install
npm run tauri dev
~~~

Drag a raw .dem, Valve .dem.bz2, or .zst replay into the desktop window. Compression is detected from its contents. The map shows preloaded player positions, sampled live entities, death locations and versioned static placements. Layer controls independently toggle props, troopers, objectives, camps, pickups, Urn, Sinner's Sacrifice, death markers, other interactables, tunnel artwork and rat-tunnel artwork. Use the scrubber to compare the values with the in-game replay. It is not yet a claim that every planned data layer or state transition has been validated.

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

**Asset decision for Afterlock:** the current Stage 0 preview requests top-down map image layers from the community Deadlock API at runtime; extracted game models are not bundled in the repository or installer. The local Steam install stores compiled Source 2 assets in VPK archives, and Afterlock does not yet include a supported model decoder or renderer. Do not describe Valve-derived images, models or map geometry as MIT/CC0 or as Afterlock-owned. Before public distribution, review the API provider's terms and Valve's live fan-art rules; obtain written permission before commercial or monetized use.

This policy summary is not legal advice. Before releasing an installer with Valve-derived map art, re-check the live agreement and any Deadlock-specific subscription terms.


## Map-layer implementation notes (current PR branch)

The map now renders the following categories with independent controls: static props (wooden/metal crates and statues), lane/neutral troopers, live objectives, static neutral camps, active pickups (health, Soul Bag, Rejuvenator), Soul Urn locations/carrier, Sinner's Sacrifice machines, death markers, other fixed interactables, tunnel artwork and rat-tunnel artwork.

Dynamic entities with current/max health show a bar; objective and Sinner's Sacrifice bars also print the numeric current/max values. Player markers show health bars and are sized using a bounded, replay-relative Z cue. The player table includes X/Y/Z, health, max health, raw life-state, hero ID, team and current/spent Souls.

Neutral-camp timers use `m_vecNeutralCampTimerOrigins`, `m_vecNeutralCampNextSpawnTimes`, and `m_vecNeutralCampTimerIsMidBoss` when the game-rules serializer exposes decoded vectors. Mid-Boss also uses `m_tNextMidBossSpawnTime` when available. Timers are compared with the sampled replay game clock so countdowns stop during game-time pauses. The map API provides static camp positions and tier labels; the parser's vector-to-camp association still requires a replay comparison.

Box/statue disappearance is timestamped from zero-health observations (where health/max-health are available) or a Boon `Deleted` event. A Boon `LeftPvs` event is not destruction: it only means the entity left the potentially visible set. Serial changes are checked to avoid treating entity-slot replacement as a break.

Death markers retain only victim coordinates and tick/time. They are drawn only if the coordinate is within 1024 world units of an interpolated player sample at the event time. This is a conservative coordinate sanity check, not proof of the coordinate transform.

The map API's client-version identifier is deliberately not equated with the replay header build number. The latest known map asset version is used and labelled as such; old/new geometry placement changes may therefore remain possible.

**Still not claimed as validated:** installed-app rendering, exact world-to-map alignment for all entities, team/hero interpretation, all health values, exact death coordinates, camp timer indexing, wood-versus-metal crate matching, statue pickup semantics, tunnel/floor height thresholds, and actual prop disappearance timestamps. The supplied `test0.dem` is present at the user's Steam replay path, but this workspace has no Rust toolchain to rerun the parser and compare those values with the in-game view.

## Replay combat overlays (current PR branch)

The map also reads replay combat messages locally:

- Gunfire starts from the recorded `CMsgFireBullets` origin and shooter entity. When a recorded target point is present, the tracer uses that endpoint. When it is absent, Afterlock may derive a direction/range endpoint from the recorded angles and range; those paths are dashed to distinguish them from exact target coordinates.
- `CMsgBulletImpact` events draw the recorded trace segment to the impact point and show the damage value carried by that event when present. The short animation is a replay-time visualization of the recorded event, not a reconstruction of every rendered bullet particle.
- Ability overlays use the important-ability-used notification (with the ability name where supplied) and ability contact/impact notifications (with numeric ability IDs where supplied). They are separate from ordinary gunfire and have independent map-layer controls.
- Events are associated with sampled anonymous hero pawn/controller entity indices. Events that cannot be matched to one of the replay's sampled player entities are not displayed as hero actions.

**Coverage limitation:** these messages are not a guarantee that every projectile, bullet tick, ability cast, or ability animation is represented. In particular, the important-ability event is selective and the contact notification is not necessarily a cast event. Compare the overlays with the original replay before treating them as a complete combat log. The user-supplied test replay is not available in the active session, so exact coverage and visual alignment still require native replay validation.

## Selectable player follow window (current PR branch)

Player map samples now include the recorded hero camera pitch/yaw/roll where available. The parser first reads `m_angClientCamera` and falls back to `m_angEyeAngles`; it also samples `m_pCameraServices.m_flOldPlayerViewOffsetZ` only when the value is within a plausible eye-height range. Missing camera height uses a labelled fallback instead of inventing a decoded value.

Click a player marker on the top-down map to select that anonymous player slot. The marker receives a bright double-ring highlight and a floating perspective window opens. The panel:
- follows the selected player's replay-time position and camera orientation while scrubbing or playing;
- is draggable by its header;
- expands to a larger view;
- minimizes to its header and restores the previous size when the minimize button is pressed again;
- closes fully with the close button, which also clears the selection/highlight.

The panel renders a perspective-projected view using the versioned top-down map image as a ground texture plus replay-sampled players, troopers, objectives, pickups and static interactables as simplified 3D markers. It also draws selected-player gunfire and ability notification effects when the matching recorded events exist. Camera direction is taken from the replay when available; if not, the panel labels a movement-heading fallback.

**Perspective reconstruction limits:** this is not the game's original first-person/third-person video feed. The replay sample and map API expose a top-down map image and entity positions/camera angles. The user's Steam VPKs contain compiled Valve models, but the project has no supported importer to turn those resources into scene meshes. The panel therefore projects the available map texture and simplified objects into perspective. It does not claim exact wall occlusion, floor elevation, model animation, or game-authentic rendering. Full 3D fidelity still needs a local asset decoder/renderer and replay camera-origin/observer validation; extracted Valve assets must remain clearly attributed and must not be presented as Afterlock-owned.

Frontend regression tests cover camera yaw interpolation across the -180/180-degree boundary and perspective projection for forward, behind-camera, and pitch-aligned points. Actual camera values and the visual approximation still need comparison against the native Deadlock replay.


