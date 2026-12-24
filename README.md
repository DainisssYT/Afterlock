# Afterlock

A free desktop replay coach for Deadlock. Afterlock analyses a match locally using fixed rules and presents player mistakes, their evidence, and advice on a full-screen top-down map. Community reviews and shared advice are planned for later stages.

The app is intended for Windows and Linux. It has no paid servers and does not upload replay files for local analysis.

## Download

[Download the latest Afterlock Windows installer](https://github.com/DainisssYT/Afterlock/releases/latest).

The installer is published automatically when changes land on `main`. Download the `.exe` setup file from the latest release and run it to install Afterlock.

AI was used in the development of this app.

## Current development status

The project follows Afterlock_Development_Plan.docx in order. The licensed UI asset pack is included in assets/; see the asset guide in docs/ASSET_AND_UI_GUIDE.md.

**Current stage: Stage 0 — Proof of concept.** The top bar shows the installed version and has a one-click update check that opens the newest Windows installer when a newer release is available. The map preview combines anonymous player positions and adjustable trails (0 seconds through the whole match), live troopers, objectives and pickups, optional death markers, replay gunfire and ability overlays, health indicators, camp timers when available, and manually toggleable tunnel artwork. Crates, breakables and golden statues are placed from replay entities while they exist in the recorded match; map placements are used to distinguish wood and metal crate markers. Shops have their own map layer and icon. Player-follow uses a reconstructed 3D camera, replay player positions and Deadlock hero models converted from the user's Steam installation. On first use, Afterlock downloads the official ValveResourceFormat Source 2 Viewer CLI 21.2, checks its published SHA-256, and caches converted models locally. Hero animation switches between exported idle and run clips using replay movement. The Midtown spectator view reads the local world index and converts world models on demand, retaining nearby geometry around the camera. Some resources may be skipped when their exported draw calls cannot be mapped reliably. The minimap remains as a low fallback surface while geometry loads; eye view uses reconstructed character arms where supported; dedicated first-person assets remain unverified. The replay itself does not contain baked world geometry. The shop activity panel displays recorded item and ability changes, resolved through the matching local Boon catalog when available. Player samples use approximately 30 Hz; moving map samples use approximately 10 Hz. The map uses the latest available Deadlock API assets and displays that asset version separately from the replay header build number. Height affects marker size as a bounded relative cue; floor and tunnel detection are not inferred. This is still not a full Stage 1 replay coach and map layers need comparison against the native in-game replay. The desktop shell uses Tauri v2, TypeScript/Vite, and Boon Rust parser 0.21.0. It inspects raw replays and locally decompresses Zstandard- or BZip2-compressed downloads. Player and death-event data are kept anonymous; no player names or Steam IDs are collected. Player and moving-map timelines are streamed in bounded batches. Neither the replay nor its parsed samples are uploaded.

The spectator camera defaults to a reconstructed shoulder view with the selected
hero visible. Use the camera button to switch to an eye view. The shoulder offset
is shortened against loaded world geometry; it is an approximation of the game
camera. Hero clips follow replay time so seeking is repeatable.
The camera uses recorded roll when available. Midtown loading prioritizes likely
street, floor and wall meshes when baked geometry has no placement hint.
After the first geometry appears, the viewer converts up to four local world
resources per batch. Repeated placements share an instanced draw where possible;
mirrored placements remain separate to preserve face orientation.
The replay header name `start` is treated as Midtown, matching the map artwork
loader. Other map names do not automatically load the Midtown world.
World streaming batches local conversions, checks GLB bounds before decoding
distant models, and limits resident resources. The budget is an estimate of
CPU and GPU storage, not a hard limit on total application memory. A cold cache
can still take time to populate; resources without usable location hints are
probed in bounded batches near the spectator. The converter runs without a
visible console window on Windows. The 2D trail uses consecutive recorded
positions and breaks at missing samples and implausible jumps.

World bounds are cached with the local game revision so later sessions can
skip loading distant resources until the spectator approaches them.
The spectator uses a moving region of directional shadows for loaded scenery
and actors. Lighting is an approximation of the game; baked lighting is not reproduced.
Hero conversion includes alternate idle and movement clip names for models that
do not use the primary names. Models without matching clips remain static.
When directional clips are available, movement relative to the replayed facing
selects forward, backward or sideways running. Missing directions use the
forward clip.

Eye view reconstructs an arm pose from the selected hero's local character mesh
when its skeleton has both arm chains. This is a fallback, not the game's view
model; unsupported skeletons show the world without arms. Dedicated first-person
models and action poses remain unverified.
When a replay lacks a view height, the 3D camera uses the local hero's eye or
head bones when available, falling back to the generic height otherwise.

The spectator scene also loads local Deadlock models for identified crates, team troopers,
guardians, walkers, patrons, the mid boss, urns and Sinners' Sacrifice vaults. It uses
replay positions and estimated movement direction for NPCs, with idle and movement
clips where available. Unmapped objects and last-seen entities remain markers.
Exact NPC variants, orientation and first-person view models still need validation.
For moving NPCs, the viewer estimates facing from the sampled path and retains
the last heading while stationary. This estimate follows replay time when seeking;
it cannot determine where an idle NPC is looking before it has moved.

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
- Source 2 Viewer is used as a locally downloaded conversion tool under the MIT license. Afterlock keeps its `THIRD_PARTY_NOTICES.txt` beside the cached converter; see [third-party notices](docs/THIRD_PARTY_NOTICES.md).

Deadlock, including its character models, maps, textures and other game content, is Valve property. Afterlock is an unofficial fan project and is not affiliated with or endorsed by Valve. Afterlock does not claim ownership of Valve game assets; no extracted Valve models are bundled in this repository or installer. The local 3D viewer reads the user's own Steam game files, converts hero and Midtown world models into a cache on that PC, and does not upload those assets.

