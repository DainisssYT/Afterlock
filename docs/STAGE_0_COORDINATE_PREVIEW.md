# Stage 0 — player coordinate preview

The desktop app has a provisional 2D view driven by anonymous player snapshots sampled approximately once per second from the replay parser. Playback therefore follows the sampled positions, not every original demo tick.

## What the view does

- Fits a stable X/Y coordinate plane to all valid player positions in the loaded replay. The frame does not recenter when the user scrubs.
- Draws a distinct marker for each detected anonymous player slot (P1–P12).
- Draws the sampled movement trail only up to the selected replay time. It does not show future positions.
- Uses a different marker shape for each observed numeric team number, while retaining a per-player colour and P-number label.
- Lets the user scrub the sampled timeline or play it at 0.5×, 1×, 2×, or 4×. The table and map are updated from the same selected snapshot.
- Shows the raw coordinate tick labels and the replay map/build metadata.

## Important limits

This is a **coordinate preview**, not the final Deadlock minimap. It does not use a Deadlock map image, a hand-calibrated transform, or any of the static map geometry. The player coordinate data and team identifiers have not yet passed the ten-value in-game comparison. Marker movement is an inspection aid, not proof that the positions align with the in-game screen.

No camps, crates, snacks, troopers, objectives, Urn, statues, mistakes, or other objects are drawn. Their entity presence and positions are still unverified. The SVG in `assets/mockups/fullscreen-map-concept.svg` is an original layout illustration with invented geometry; do not use its decorative streets as game coordinates.

## How to test the preview

1. Open Afterlock and drop the same replay that is open in Deadlock's replay viewer.
2. Start the Deadlock replay at a visible timestamp.
3. In Afterlock, click Play or scrub to the same approximate match time.
4. Compare a few obvious player movements and direction changes. Check whether the marker changes position in the same moments.
5. For actual map alignment, keep the separate five-position transform check outstanding until the coordinate transform and authorized map background are known.

Do not mark Stage 0 complete based only on this view. The ten in-game value comparisons, five map-position comparisons, entity-layer inspection, game-mode mapping, and map-art rights checks remain separate gates.


## Installed app version

The top bar displays the installed Afterlock version using Tauri's runtime app-version API. Release automation updates `src-tauri/tauri.conf.json` before bundling, so the displayed version follows the actual installer version instead of a separately hard-coded frontend constant. Browser previews show `DEV` because they are not running as the installed desktop application.
