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
