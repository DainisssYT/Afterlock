# Stage 0 — findings from the supplied replay

**Private test input:** the user-supplied test0.dem. The replay itself is not included in this repository. Findings below contain metadata and aggregate counts only; no player names, Steam IDs, account identifiers, or field values are recorded.

## Container and match metadata

| Item | Observed value |
|---|---|
| File format | Source 2 PBDEMS2 |
| Compression | Uncompressed |
| File size | 279,593,869 bytes |
| Map name in demo header / server info | start |
| Build number | 10932 |
| Demo version name | valve_demo_2 |
| Playback duration | 1,730.015625 seconds (28m 50.015625s) |
| Playback ticks | 110,721 |
| Tick interval | 0.015625 seconds (64 ticks/second) |
| Server max-client setting | 31 |
| Raw server session game-mode string | deathmatch |

The player describes this replay as Standard mode. The server's raw string is recorded without assuming it is the UI's mode name. This mapping must be checked against the in-game replay.

The demo's game_info field did not provide player information or a match ID in the inspected file-info message.

## Command and packet inventory

The outer command stream contained:

| Command | Count |
|---|---:|
| DEM_Packet | 110,721 |
| DEM_FullPacket | 29 |
| DEM_SignonPacket | 10 |
| DEM_FileHeader | 1 |
| DEM_SendTables | 1 |
| DEM_ClassInfo | 1 |
| DEM_StringTables | 1 |
| DEM_SyncTick | 1 |
| DEM_Stop | 1 |
| DEM_FileInfo | 1 |

The inner packet scan counted 2,528,395 messages across 54 distinct message types. svc_PacketEntities appeared 110,750 times. This is enough packet volume to justify using a replay snapshot parser rather than inferring the map from a sparse event-only feed.

## Class catalogue

The demo's class-info message contained 897 network class definitions. Relevant examples in that catalogue include:

- Players: CCitadelPlayerPawn, CCitadelPlayerController
- Troopers: CNPC_Trooper, CNPC_TrooperNeutral, CNPC_TrooperBoss
- Crates / breakables: CItemCrate, CCitadel_BreakableProp, CBreakableProp, CBreakable
- Pickups: CCitadel_Pickup_Health, CCitadel_Pickup_SoulBag
- Bosses / structures: CNPC_MidBoss, CNPC_Boss_Tier2, CNPC_Boss_Tier3, CNPC_Boss_Tier3Core, CNPC_BarrackBoss
- Other map objects: CCitadel_Nano_Predatory_Statue, CCitadelItemPickupIdol, CCitadelItemPickupRejuv

**Interpretation:** these are definitions available in the replay's class catalogue. They are not a list of entities proven to have spawned during this match. The new app field inventory is designed to report actual active entities and their decoded field paths during playback.

## Event inventory

The legacy game-event descriptor table defined 190 event schemas. The replay contained 78 legacy event instances:

| Event | Count |
|---|---:|
| player_death | 76 |
| hltv_versioninfo | 1 |
| match_clock | 1 |

The player_death schema includes key names for victim and attacker references, weapon/headshot information, bounty/dropped currency, assists, and victim coordinates (victim_x, victim_y, victim_z). This confirms the event's schema contains coordinate-named fields; it does not yet validate the coordinate system or exact relationship to the map.

Relevant Citadel user-message types seen in the replay include:

| Message type | Count | Potential use |
|---|---:|---|
| Damage | 48,061 | Damage evidence and health-change correlation |
| CurrencyChanged | 27,138 | Economy timeline / souls correlation |
| BossDamaged | 249 | Objective damage timeline |
| BossKilled | 21 | Objective / boss kill events |
| PlayerRespawned | 75 | Alive/dead state transitions |
| SoulBagPickup | 17 | Pickup events |

These are raw message-type counts, not yet validated gameplay fields or complete rule triggers. Their protobuf message schemas need to be decoded and their payloads cross-checked before they become app features.

## Coordinate and visibility implications

Deadlock's Source 2 positions are stored as cell coordinates plus in-cell offsets. A field that looks like a position offset is not a complete world position by itself. The Boon crate provides a world_position helper to combine the corresponding cell/offset components once the correct serializer paths are identified.

Entities can remain in the parser's entity container after leaving the client's potentially visible set, with their active flag set to false. Therefore:

- The app counts currently active entities for map-layer evidence.
- A missing active entity sample is not proof the object is absent from the world.
- A static, patch-versioned position list may still be necessary for crates and other world objects that are not present in the replay's active entity set.
- Fog/PVS-aware map rendering should distinguish "not currently active/observed" from "destroyed".

## Stage 0 decision

**What is confirmed:** the file is readable Source 2 PBDEMS2 data; it contains regular packet-entity updates, a rich event stream, player-related, trooper, crate/breakable, pickup and objective class definitions, and useful death/damage/currency/boss-related message types.

**What is not confirmed yet:** actual player entity serializer paths, player position/team/hero/health/souls fields, map-object positions/states, camp soul values, intact breakable positions, the exact interpretation of the raw game-mode string, and the coordinate-to-map transform.

**No gameplay-layer support is being claimed yet.** Ten real values still need to be compared with the in-game replay, and map-art rights must be checked before using Valve-derived artwork.


## Flattened serializer schema — deeper inspection

The replay's own `DEM_SendTables` command was decoded into its flattened serializer metadata. It contains **942 serializer definitions, 3,191 symbol strings, and 2,117 flattened field definitions**. The separate `DEM_ClassInfo` table contains 897 network class definitions.

This is stronger evidence than the class catalogue alone: the following field names and types are in the schema carried by this exact replay. They remain **field-schema candidates**, not proof that the entity was active at every moment, that the field value was populated, or that its meaning matches the in-game HUD.

| Serializer / class | Candidate fields found in its schema | Why it matters |
|---|---|---|
| `CCitadelPlayerPawn` (219 fields) | `m_iHealth` (int32), `m_iMaxHealth` (int32), `m_iTeamNum` (uint8), `m_lifeState` (uint8), controller handles, spawned/loading hero ID paths | Player health, team, life state and hero identity candidates |
| `CCitadelPlayerController` (105 fields) | `m_iTeamNum` (uint8), pawn and hero-pawn handles; nested PlayerDataGlobal paths for `m_iLevel`, `m_iHealth`, `m_iHealthMax`, `m_bAlive`, `m_nHeroID`, `m_iGold`, `m_iGoldNetWorth`, `m_iDeaths`, `m_iPlayerKills`, `m_iPlayerAssists`, `m_iLastHits` and objective/hero damage | Links controller to pawn and provides likely match-summary/economy fields |
| `CItemCrate` (82 fields) | `m_iHealth`, `m_iMaxHealth`, `m_iTeamNum`, `m_eLootType` | Crate state/type candidates |
| `CCitadel_BreakableProp` (82 fields) | `m_iHealth`, `m_iMaxHealth`, `m_lifeState`, `m_iTeamNum`, `m_nGoldCost` | Breakable state candidates |
| `CNPC_Trooper` (106 fields) | `m_iHealth`, `m_iMaxHealth`, `m_lifeState`, `m_iTeamNum`, `m_NPCState` | Trooper position/team/health state candidates |
| `CCitadel_Pickup_Health` (83 fields) | Standard entity/base-component fields | Healing pickup candidate; no specific health-payload field confirmed in this inspection |
| `CCitadel_Pickup_SoulBag` (84 fields) | `m_iGoldReward` | Soul-bag reward candidate |
| `CNPC_MidBoss` (104 fields) | `m_iHealth`, `m_iMaxHealth`, `m_lifeState`, `m_iTeamNum`, `m_NPCState` | Mid-Boss health/state candidates |
| `CNPC_Boss_Tier3` (108 fields) | Common NPC health/state fields plus `m_eAliveState` | Structure/boss state candidate |
| `CNPC_BarrackBoss` (106 fields) | Common NPC health/state fields | Guardian/Walker/Barracks-family state candidate; precise semantic mapping still required |
| `CCitadel_Nano_Predatory_Statue` (83 fields) | Base entity/component fields | Statue candidate; active instances must be checked |
| `CCitadelGameRules` (73 fields) | `m_vecNeutralCampTimerOrigins`, `m_vecNeutralCampNextSpawnTimes`, `m_vecNeutralCampTimerIsMidBoss`, game-state start/end and state fields | Promising source for fixed neutral-camp positions/timers; values and vector indexing still require validation |

### Player world-position candidate

The pawn's body component points to a `CBodyComponentBaseAnimGraph`-family serializer. The nested skeleton-origin serializer defines split coordinates:

- `m_cellX`, `m_cellY`, `m_cellZ` (uint16)
- `m_vecX`, `m_vecY`, `m_vecZ` (networked quantized-float components)
- `m_nOutsideWorld` (uint16)

These are cell + in-cell offset pieces, not three standalone world-position floats. The final resolved property paths must be taken from Boon's serializer lookup in the live parser report, then combined with the correct cell/offset conversion. Do not plot only the offset components.

### What can safely be concluded

- **Health/team/life state:** schema definitions exist for player pawns and relevant NPCs.
- **Hero identity:** candidate hero ID paths exist on the pawn/controller records.
- **Economy:** controller PlayerDataGlobal exposes gold/net-worth candidate properties; a CurrencyChanged user-message stream is present.
- **Camps:** game-rules fields expose camp timer origins and next-spawn times, which may help build a patch-versioned camp-position list.
- **Breakables:** crate/breakable schemas expose health/state/loot fields, but a full intact-object world list is not established by this alone.
- **Positions:** a split world-coordinate serializer exists, but its full final property path, value decoding and transform to the supplied map image still need cross-checking.

### Still required

The app's sampled field report must confirm which of these schema candidates actually occur on active entity instances during the supplied replay. Then choose ten timestamps/values and compare parser output with the in-game replay. Only after that should the first permanent replay snapshot data model and the Stage 1 map coordinate transform be approved.


## Player snapshot inspector added to the Stage 0 app

The app now extracts a lightweight anonymous player sample about once per second from the replay. The sampling interval is calculated from the file's playback time and playback tick count rather than hard-coding 64 ticks/second.

For each controller index mapped to a 0-based slot, the inspector tries the recorded hero-pawn handle first and then the pawn handle. It displays:

- slot, team number and numeric hero ID;
- world X/Y in Source 2 Hammer coordinates;
- current and maximum health;
- raw life-state;
- current currency and spent currency, kept separate.

The position calculation uses the serializer paths:

- `CBodyComponent.m_skeletonInstance.m_vecOrigin.m_cellX/Y/Z`
- `CBodyComponent.m_skeletonInstance.m_vecOrigin.m_vecX/Y/Z`

The currency fields are sampled as separate values:

- `m_nCurrencies.m_nCurrencies`
- `m_nSpentCurrencies.m_nSpentCurrencies`

Player hero ID is read from `m_PlayerDataGlobal.m_nHeroID` on the controller. Player pawn/team/health/life-state fields are read from the resolved pawn entity. No player name or Steam ID property is requested.

These paths follow the Boon 0.20.0 player-tick and entity inspection examples. They are present in the replay schema, and the app now has extraction code, but **Stage 0 still requires the app to run on the replay and ten values to be compared with the in-game replay**. Controller slot identity, each handle link and every field's meaning must be verified before the Stage 1 map uses them as trusted data.

The inspector is diagnostic only. It is not the final permanent Match/Snapshot data record, which the plan says must be proposed for approval only after Stage 0.
