# Stage 0 — top-down Deadlock map preview

After replay parsing, Afterlock displays the Deadlock map as a top-down 2D image and overlays anonymous player positions and their past sampled trails. Playback is driven by the existing player snapshots (approximately one sample per second), not every replay tick.

## Map artwork and versioning

- The image layers are fetched at runtime from the community Deadlock API: https://api.deadlock-api.com/docs.
- The API returns the game map image layers and the minimap radius. The current supported Midtown layers are composited in the documented order: base street layer, mid-tunnel overlay, then rat-tunnel overlay.
- The images are not copied into the repository or installer. This avoids re-hosting Valve-derived image files in the project, but the third-party service and its redistribution terms still need review before a public release.
- The UI displays the API's selected client asset version separately from the replay's internal `build_num`. Those version fields are not interchangeable, and this preview does not claim the map asset is the exact historical client version of the replay.
- The replay file and player snapshots are never sent to the map service. Only a client-version list/map-asset request is made.

## World-to-map transform

The map service's game-derived minimap transform for radius `R` is:

```text
left = (worldX + R) / (2 * R)
top  = (R - worldY) / (2 * R)
```

For current Midtown map assets, the source defines `R = 10752`. This preserves axis orientation: positive world X moves right, positive world Y moves up (toward the top of the image). The app uses the radius returned by the API rather than hard-coding it. Sample positions outside the returned map bounds are not drawn at the nearest edge.

The transform has built-in sanity checks for the centre and the north-west/south-east map corners. These checks verify the formula, not that replay positions match five in-game reference positions.

## What the view does

- Fits the actual map artwork inside the map panel without stretching it.
- Draws player markers at their transformed world coordinates.
- Draws sampled trails only up to the selected replay timestamp; no future path is shown.
- Keeps anonymous player colours, P1–P12 labels, team marker shapes, play/pause, timeline scrubbing, and 0.5×/1×/2×/4× playback.
- Keeps the player snapshot table linked to the same selected timestamp.
- Shows an explicit map-load error rather than displaying a guessed coordinate plane when network assets are unavailable or the replay names an unsupported map.

## Validation still outstanding

The actual game map artwork and world-to-minimap formula now come from game-derived map assets/data, but Stage 0 is not complete. The following still require an in-game comparison:

1. Run the installed app on the supplied replay.
2. Compare ten independent player values with the in-game replay.
3. Compare at least five player coordinates against visible locations in the matching in-game minimap at the same timestamps.
4. Inspect the active-entity inventory for camps, crates, snacks, troopers, objectives, Urn, statues and other planned layers.
5. Confirm the game-mode label and make a final map-art rights decision.

The preview is a real top-down map with player overlays, not a fully validated tactical map and not yet a source of player-mistake analysis.
