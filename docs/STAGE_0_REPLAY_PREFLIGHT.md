# Stage 0 — replay proof of concept

**Status: started, not complete.** This note records what the current scaffold can inspect and what still requires a real Deadlock replay. It deliberately does not define the permanent gameplay data records.

## Implemented in this branch

- Tauri v2 desktop shell with a TypeScript/Vite frontend.
- Native Tauri file-drop handling. The first test path is to drag a replay file into the app window.
- Boon Rust parser pinned to `boon-deadlock = 0.20.0`.
- Local parser preflight:
  - Opens an uncompressed `.dem` file.
  - Calls Boon's demo verification and reads its map/build metadata and duration.
  - Extracts game event names and counts.
  - Streams parser snapshots and reports the peak active count for each raw entity class.
  - Emits progress updates during snapshot scanning.
- Zstandard signature detection independent of the file extension. Compressed replay decompression is not included yet.
- Aggregate-only report: no Steam IDs, player names, or raw position/health data are displayed or sent to the frontend.
- A Stage 0 checklist in the UI that leaves gameplay fields unverified.

## Known limitation

The development plan says to ask before adding a library. The Open-file picker is therefore not included in this first commit; use Tauri's built-in drag-and-drop event. A native file picker would normally use the official Tauri dialog plugin, but that is an additional dependency and has not been added.

The Zstandard magic is recognised (including files whose suffix may be `.bz2`), but no decompression library is included yet. A compressed file returns an explicit message rather than being misread as a raw demo. The initial parser smoke test must use an uncompressed `.dem`.

## Data availability matrix

| Plan data | What this build knows | Status |
|---|---|---|
| Match map/build/duration | Boon metadata fields are read and shown | Parser path implemented; real replay still required |
| Player identity / hero | Raw entity class counts only | Not validated |
| Team | No field extraction yet | Not validated |
| Position (x/y) | No field extraction yet | Not validated |
| Health / max health / alive | No field extraction yet | Not validated |
| Souls / unspent souls | No field extraction yet | Not validated |
| Neutral camps / Haunts | Raw class names only | Not validated |
| Wooden / Tough crates | Raw class names only | Not validated |
| Healing Snacks | Raw class names only | Not validated |
| Objectives / health | Raw class names and event names only | Not validated |
| Troopers | Raw class names only | Not validated |
| Soul Urn / buff statues | Raw class names and event names only | Not validated |
| Death / damage / pickup / break events | Event-name inventory only; payload semantics and positions are not yet inspected | Not validated |
| Static positions for intact breakables | Not built | Not validated |
| Map image / geometry rights | Not determined by parser output | Manual rights check required |

## What is needed to complete Stage 0

1. Run this build on one real, uncompressed Deadlock replay from the supported game version.
2. Save the private replay locally; do not commit replay files to Git.
3. Inspect the raw entity class inventory and serializer field names for player pawns, objectives, breakables, healing snacks, camps and other world objects.
4. Confirm which fields have usable values at multiple points in the replay (including position, team, health, alive state, souls and unspent souls).
5. Confirm whether breakable entities are present while intact or only reported when destroyed.
6. Compare ten concrete values at known replay moments against the in-game replay. Record the observed timestamp, entity/value, parser output, in-game value and pass/fail in a local test note. Do not invent expected values.
7. Verify any proposed Deadlock map image or geometry source and its rights before bundling it.
8. Decide the map-coordinate transform and how it changes between map versions.
9. Only after the evidence is collected, propose the permanent, versioned replay snapshot/object/event data records for approval.

## Running locally

Install the Tauri v2 prerequisites for your operating system, Rust 1.88+, and Node.js. Then run:

```sh
npm install
npm run tauri dev
```

Drag an uncompressed `.dem` file into the desktop window. The report lists raw entity classes and game event names. It is not yet a playable map or a claim that every planned data layer is supported.

## Dependency and compatibility note

- Tauri v2 is the framework selected in the development plan.
- Boon is used as the plan's recommended Rust replay parser. The dependency is pinned exactly to `0.20.0` so parser behavior does not change silently on a future version update.
- Boon's documentation says demos recorded with the City Never Sleeps update (29 September 2026) or later require Boon 0.11.0 or later. This pin is newer than that minimum.
- Boon currently documents Rust 1.88+ and edition 2024.

This is an initial implementation, not a Stage 0 completion claim.
