# Afterlock

A free desktop replay coach for Deadlock. Afterlock analyses a match locally using fixed rules and presents player mistakes, their evidence, and advice on a full-screen top-down map. Community reviews and shared advice are planned for later stages.

The app is intended for Windows and Linux. It has no paid servers and does not upload replay files for local analysis.

## Download

[Download the latest Afterlock Windows installer](https://github.com/DainisssYT/Afterlock/releases/latest).

The installer is published automatically when changes land on `main`. Download the `.exe` setup file from the latest release and run it to install Afterlock.

AI was used in the development of this app.

## Current development status

The project follows Afterlock_Development_Plan.docx in order. The licensed UI asset pack is included in assets/; see the asset guide in docs/ASSET_AND_UI_GUIDE.md.

**Current stage: Stage 0 — Proof of concept.** The top bar reads the installed application version from Tauri at runtime, so release versions are shown from the actual desktop bundle rather than a hard-coded UI string. The app also shows a provisional 2D player-coordinate preview after parsing: anonymous player markers, past movement trails, and play/scrub controls. It plots raw Source 2 X/Y coordinates on a replay-fitted plane; it is not yet aligned to the Deadlock minimap and has no validated world-object layers. The desktop shell uses Tauri v2, TypeScript/Vite, and Boon Rust parser 0.20.0. It can inspect an uncompressed replay dropped into the desktop window and report metadata, raw event names, active entity classes, sampled entity field paths/types, legacy event key names, and an anonymous one-second player snapshot scrubber. The local inspector shows anonymous numeric player-state samples for validation; it does not read player names or Steam IDs and does not upload the replay or samples. This is still a preflight inventory, not a playable map or a claim that every planned map layer is supported.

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

Drag an uncompressed Deadlock .dem replay into the desktop window. Zstandard-compressed replay files are detected but not decompressed in this initial proof of concept.

Build the frontend:

~~~sh
npm run build
~~~

## Licences

- Tabler icons: MIT; see assets/icons/tabler/LICENSE.
- Inter font: SIL Open Font Licence 1.1; see assets/fonts/Inter-OFL.txt.
- The original map UI mockup and project-authored source files are provided for this project.

Deadlock is a Valve property. Afterlock is an unofficial fan project and does not claim ownership of Valve game assets. Check rights before redistributing any Valve-derived images or map geometry.
