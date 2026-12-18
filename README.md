# Afterlock

A free desktop replay coach for Deadlock. Afterlock analyses a match locally using fixed rules and presents player mistakes, their evidence, and advice on a full-screen top-down map. Community reviews and shared advice are planned for later stages.

The app is intended for Windows and Linux. It has no paid servers and does not upload replay files for local analysis.

## Download

[Download the latest Afterlock Windows installer](https://github.com/DainisssYT/Afterlock/releases/latest).

The installer is published automatically when changes land on `main`. Download the `.exe` setup file from the latest release and run it to install Afterlock.

AI was used in the development of this app.

## Current development status

The project follows Afterlock_Development_Plan.docx in order. The licensed UI asset pack is included in assets/; see the asset guide in docs/ASSET_AND_UI_GUIDE.md.

**Current stage: Stage 0 — Proof of concept.** The top bar reads the installed application version from Tauri at runtime. The current map preview combines anonymous player positions/trails, live troopers and objectives, live pickups/Sinner's Sacrifice entities, static crates/statues/camps/interactables, timestamped breakable removals, optional death markers, replay gunfire/bullet-impact and ability-notification overlays, health indicators, camp/Mid-Boss timers when the replay exposes their fields, and manually toggleable tunnel/rat-tunnel artwork. Players can be selected from a map marker or the player legend; a highlighted player-follow panel tracks their recorded camera direction and offers drag, expand, minimize/restore and close controls. Its perspective is reconstructed from the top-down map texture and replay entities rather than original 3D map meshes or game video. Player samples use approximately 30 Hz; moving map samples use approximately 10 Hz. The map uses the latest available Deadlock API map assets and displays that asset version separately from the replay header build number. Height affects marker size only as a bounded relative cue; it does not infer a floor or switch tunnel layers automatically. This is still not a full Stage 1 replay coach and these map layers still need comparison against the native replay in-game. The desktop shell uses Tauri v2, TypeScript/Vite, and Boon Rust parser 0.21.0. It can inspect raw replays and locally decompress Zstandard- or BZip2-compressed downloads. Player and death-event data are kept anonymous; no player names or Steam IDs are collected. Player and moving-map timelines are streamed in bounded batches. Neither the replay nor its parsed samples are uploaded.

- Stage 0 implementation and remaining validation: docs/STAGE_0_REPLAY_PREFLIGHT.md
- Findings from the supplied test replay: docs/STAGE_0_REPLAY_FINDINGS.md
- Asset and licence guide: docs/ASSET_AND_UI_GUIDE.md

No replay files or private reference data belong in Git.

## Development setup

Requirements:
- Node.js 22 or later
- Rust 1.88 or later (edition 2024)
- The operating-system prerequisites for Tauri v2

Install frontend dependencies and start the desktop app:

~~~sh
npm install
npm run tauri dev
~~~

Drag a raw Deadlock .dem replay, a Valve .dem.bz2 download, or a .zst replay into the desktop window. Compression is detected from the file signature; decompression happens locally through a temporary file (2 GiB decompressed-size limit).

Build the frontend:

~~~sh
npm run build
~~~

## Licences

- Tabler icons: MIT; see assets/icons/tabler/LICENSE.
- Inter font: SIL Open Font Licence 1.1; see assets/fonts/Inter-OFL.txt.
- The original map UI mockup and project-authored source files are provided for this project.

Deadlock is a Valve property. Afterlock is an unofficial fan project and does not claim ownership of Valve game assets. Check rights before redistributing any Valve-derived images or map geometry.
