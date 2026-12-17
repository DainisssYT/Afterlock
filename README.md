# Afterlock

A free desktop replay coach for Deadlock. Afterlock analyses a match locally using fixed rules and presents player mistakes, their evidence, and advice on a full-screen top-down map. Community reviews and shared advice are planned for later stages.

The app is intended for Windows and Linux. It has no paid servers and does not upload replay files for local analysis.

AI was used in the development of this app.

## Current development status

The project follows [Afterlock_Development_Plan.docx](Afterlock_Development_Plan.docx) in order. The licensed UI asset pack is included in `assets/`; see [the asset guide](docs/ASSET_AND_UI_GUIDE.md).

**Current stage: Stage 0 — Proof of concept.** The initial desktop shell uses Tauri v2, TypeScript/Vite, and Boon Rust parser `0.20.0`. It can inspect an uncompressed replay dropped into the desktop window and report metadata, raw event names, and raw entity-class counts. This is only a parser inventory, not validation of player/map fields or a playable map. See [Stage 0 status](docs/STAGE_0_REPLAY_PREFLIGHT.md).

No replay files or private reference data belong in Git.

## Development setup

Requirements:
- Node.js 22 or later
- Rust 1.88 or later (edition 2024)
- The operating-system prerequisites for Tauri v2

Install frontend dependencies and start the desktop app:

```sh
npm install
npm run tauri dev
```

Drag an uncompressed Deadlock `.dem` replay into the application window. Zstandard-compressed replay files are detected but not decompressed in this initial proof of concept.

Build the frontend:

```sh
npm run build
```

## Licences

- Tabler icons: MIT; see `assets/icons/tabler/LICENSE`.
- Inter font: SIL Open Font Licence 1.1; see `assets/fonts/Inter-OFL.txt`.
- The original map UI mockup and project-authored source files are provided for this project.

Deadlock is a Valve property. Afterlock is an unofficial fan project and does not claim ownership of Valve game assets. Check rights before redistributing any Valve-derived images or map geometry.
