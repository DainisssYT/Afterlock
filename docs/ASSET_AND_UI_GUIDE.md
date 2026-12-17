# Afterlock — asset register and full-screen map UI guide

Checked against the project development plan and the cited licence/source pages on 17 December 2026. This is a practical asset-use record, not legal advice.

## 1. What the map must support

The development plan specifies a full-screen top-down replay map showing all 12 heroes by default, kills and objectives, with play/pause/speed/timeline controls. A mistake is marked by a red rectangle; selecting it pauses playback, zooms to the area, and opens a detail panel. The rectangle stays briefly, timeline markers permit revisiting it, and overlapping mistakes are grouped.

Version 1 map layers:
- Heroes (all 12): circles with hero name or icon; teams must differ by shape or label as well as colour.
- Neutral camps / Haunts: red circle and soul-green value; fade when cleared. Count only creeps still alive in the camp.
- Wooden crates: small wooden square.
- Metal / Tough crates: small metal square.
- Healing Snacks: green circle.
- Objectives: icon plus health bar.
- Troopers, Soul Urn, buff statues: small dots/icons and individually switchable layers.
- Crate soul text should appear only after zooming in because there are many crates.

The map is not meant to be a static illustration. It is a replay-coordinate surface with objects and hero positions layered above it. Keep the source of truth in versioned map data and the settings file, not in the pixels of a background image.

## 2. Included assets and exact licence obligations

### Tabler outline icons — included in this branch

Source: https://github.com/tabler/tabler-icons  
Source folder: `icons/outline/`  
Source revision used: `e38c1c2c9bce814509e68e0da4c02e1438d9231c` (14 December 2026)  
Licence: MIT. A copy of the upstream `LICENSE` is included at `assets/icons/tabler/LICENSE`.

These SVGs are included in `assets/icons/tabler/`:

`player-play`, `player-pause`, `player-skip-forward`, `zoom-in`, `zoom-out`, `stack-2`, `filter`, `settings`, `clock`, `target`, `skull`, `box`, `heart-plus`, `trophy`, `users`, `map-pin`, `crosshair`, `swords`, `bell`, `route`, `building`, `package`, `search`, `chevron-down`, `layout-dashboard`, `arrows-maximize`, `info-circle`, `alert-circle`, `message-circle`, `coins`, `gift`, `first-aid-kit`.

**Use rights:** free to use, modify, and redistribute, including in commercial projects. When redistributing the icons (as this branch does), retain the MIT copyright notice and permission text. Do not remove the included `LICENSE`. The SVGs are unmodified upstream vector files; their XML comments/tags are retained.

### Inter variable font — included in this branch

Source: https://github.com/google/fonts/tree/main/ofl/inter  
Source revision used: `731277002495d04cd9790f1ae3eddd88ec55a887` (17 December 2026)  
File: `Inter[opsz,wght].ttf`, copied as `assets/fonts/Inter-Variable.ttf` without modifying the font data.  
Licence: SIL Open Font Licence 1.1. The upstream `OFL.txt` is included as `assets/fonts/Inter-OFL.txt`.

**Use rights and conditions:** the font may be bundled and embedded in the free desktop application and used in commercial or non-commercial work. Do not sell the font file by itself. Any modified font must remain under the OFL and must not use a reserved font name. Keep the OFL and copyright notice with redistributed font files. The app UI can use Inter for labels/body text; use tabular numerals for timestamps, souls, scores, and health values.

### Original SVG concept — included in this branch

File: `assets/mockups/fullscreen-map-concept.svg`. This was drawn for the Afterlock design task and uses no third-party image, game texture, or copied Deadlock minimap. It is a layout and visual-style guide, not a licence-cleared Deadlock map. Its sample streets, lane routes, and example events are invented and are not gameplay data.

## 3. Additional free assets worth considering (not copied into this branch)

These are optional sources; each has its own asset-page terms. The core interface does not need them, because the included vector icons and a custom map renderer cover the listed requirements.

| Asset pack | Why it may help | Licence / attribution |
|---|---|---|
| [Kenney Minimap Pack](https://kenney.nl/assets/minimap-pack) | 150 small minimap UI tiles/icons; could help with tiny abstract markers or a prototype. It is 8×8 pixel-art, so it will look visibly pixelated and may clash with the cleaner Afterlock UI. | CC0 per the asset page; Kenney says attribution is not required. |
| [Kenney UI Pack](https://kenney.nl/assets/ui-pack) | Buttons, panels, sliders, and interface pieces if a later visual direction needs a more game-like skin. | CC0 per the asset page; attribution not required. |
| [Kenney UI Pack — Sci-Fi](https://kenney.nl/assets/ui-pack-sci-fi) | Optional alternate UI treatment. Use only selected parts; a full sci-fi skin would likely be too decorative for a coaching tool. | CC0 per the asset page; attribution not required. |
| [Kenney Game Icons](https://kenney.nl/assets/game-icons) | Generic UI / gamepad symbols if the project later needs a different icon style. | CC0 per the asset page; attribution not required. |

The CC0 assets above are not included in this branch. Download only from the linked official Kenney pages, keep the included licence files with the downloaded files, and do not use Kenney's studio logo. Kenney's support page confirms the CC0 assets can be used in commercial projects and do not require attribution.

## 4. Deadlock-specific map, hero portraits, and Valve artwork: do not treat as free assets

Do **not** copy or redistribute Deadlock's minimap image, map textures, hero portraits, ability art, logos, UI screenshots, or extracted game files as though they were CC0 or MIT. They are Valve game content, not part of the permissive icon/font licences above.

The Steam Subscriber Agreement's fan-art clause says Valve game content may be incorporated into Fan Art, but the stated permission is for **non-commercial** use; the same agreement says Valve/licensors retain ownership and separately restricts copying or creating derivative works except where permitted. That is not a general open-source asset licence, and it does not automatically settle whether a replay-analysis app may redistribute a game map. Before shipping any Valve-derived image, verify the current terms and get appropriate permission/legal review if needed.

**Safer V1 path:** use the original vector map renderer and abstract markers in this pack. Use text labels / initials instead of hero portrait art. Build the map geometry only from sources the project is allowed to use, and complete Stage 0's explicit map-image-rights check before shipping the real map. Include the planned unofficial-fan-project disclaimer, but do not assume a disclaimer grants rights.

Valve terms to re-check before release: https://store.steampowered.com/agreement/

## 5. Recommended marker system

Use both colour and a second visual cue:
- Friendly heroes: cyan circular token with the player number / hero short name.
- Enemy heroes: warm red diamond token with the player number / hero short name.
- Camps: muted red circle; show the current soul value as soul-green text. Lower opacity after cleared.
- Wooden crates: brown square; tough crates: steel square. Keep soul text hidden until zoomed in.
- Healing snacks: green circular token with a plus/heart glyph.
- Objectives: distinct shield/building glyph plus a small health bar.
- Troopers: tiny dots; switchable layer.
- Soul Urn / buff statues: distinct small glyphs, switchable as a group or individually.
- Mistakes: red outlined rectangle and a matching timeline marker. Use shape, label, and severity text; do not rely on red alone.
- Hover / selection: highlight the object and show a small tooltip; clicking a mistake pauses playback, fits the camera to the region, and opens the right panel.

All 12 players should remain visible by default. If labels collide, prioritize the selected/hovered player and offset other labels rather than hiding a player marker.

## 6. Suggested full-screen composition

The included SVG is a composition reference:
1. **Map canvas:** fills the window and remains the visual centre. It should scale with aspect-ratio preservation; pan/zoom applies to the map and all map entities together.
2. **Top floating bar:** match/version/duration, player/team/mistake/severity filters, Open replay, summary, and later the Request review / notification controls.
3. **Left floating layer card:** toggles for heroes, camps, both crate types, snacks, objectives, troopers, Soul Urn, and statues.
4. **Right floating detail panel:** selected mistake, who/when/severity, evidence, prevention advice, capitalisation advice, reviewer advice. Make it closable; closed state should give the map more room.
5. **Bottom timeline:** play/pause, current time / duration, speed, scrubber, mistake markers, and other event markers. Clicking a marker returns to that event.
6. **Map zoom controls:** compact zoom-in, zoom-out, and fit/reset controls. Keep the controls subtle and out of the way.

Use the project's existing palette from the plan: background `#0E1116`, panels `#171C24`, text `#E8EDF2`, blue accent `#0F73BF`; reserve red for mistakes. Use a restrained stroke weight and avoid noisy textures so the data remains readable.

## 7. Current Stage 0 visual prototype and remaining validation

The current player-position preview is deliberately a raw X/Y coordinate plane fitted to the replay's sampled player positions. It is useful for checking that positions change with the selected replay timestamp and that trails follow the extracted samples. It is **not** Deadlock's actual minimap, does not validate the world-to-map transform, and must not be used to approve the final map geometry. The sample streets in the SVG mockup remain decorative placeholders.

The development plan says to parse one real replay and verify positions, health, souls, camps, crates, snacks, objectives, and map image rights before implementing the final map. In particular:
The development plan says to parse one real replay and verify positions, health, souls, camps, crates, snacks, objectives, and map image rights before implementing the full UI. In particular:
- Determine the actual coordinate system and map version transform before designing the final SVG/canvas map.
- Verify whether neutral-camp, crate, snack, objective, troop, Soul Urn, and buff-statue positions/states are present in replay data. Do not invent missing fields.
- Confirm whether the parser reports destroyed breakables only; if intact-object locations require a static position list, create and version that list only after checking multiple replays.
- Keep patch-sensitive soul values, distances, time windows, and respawn values in the version-tagged settings file.
- Treat the included mockup geometry as disposable. Replace it with accurate, rights-cleared map geometry after the Stage 0 decision.

## 8. Suggested local usage

The icon SVGs use `stroke="currentColor"`, so set their colour with CSS rather than editing each path. The Inter font is bundled locally so the application can work offline; register it with a local `@font-face` rule and keep the OFL file in the release/source bundle.

Example CSS:

```css
@font-face {
  font-family: "Inter";
  src: url("../assets/fonts/Inter-Variable.ttf") format("truetype");
  font-style: normal;
  font-weight: 100 900;
  font-display: swap;
}

:root {
  --bg: #0E1116;
  --panel: #171C24;
  --text: #E8EDF2;
  --accent: #0F73BF;
  --mistake: #E05252;
}

body {
  font-family: "Inter", system-ui, sans-serif;
  font-variant-numeric: tabular-nums;
}
```

This pack is ready to be integrated later; do not start building application features from this asset-only branch until the project owner chooses the Stage 0 implementation path.
