# Afterlock asset pack

This branch is an **asset and visual-design starter pack**, not a working map implementation. The repository currently has the development plan and README but no app source tree yet.

## Included

- `icons/tabler/`: 32 selected Tabler outline SVGs for map controls, playback, layers, filters, events, and generic map objects. The Tabler MIT licence is in the same folder.
- `fonts/Inter-Variable.ttf`: the original Inter variable font from Google Fonts, with its SIL Open Font Licence in `fonts/Inter-OFL.txt`.
- `mockups/fullscreen-map-concept.svg`: an original 1600×900 layout concept for the full-screen map, floating layer controls, mistake details, and timeline.

## Important map note

The mockup's streets, lanes, buildings, and object positions are invented visual placeholders. They are **not** Deadlock's actual map, do not encode replay coordinates, and must not be used as a map calibration source. Stage 0 in the development plan must still establish the supported map version, coordinate transform, static object positions, and rights for any Valve-derived map image.

The UI is intentionally vector-first: draw the actual map geometry in the app's canvas/SVG renderer and put replay data on top. Do not use a screenshot as the production map background.

## Recommended look

Use the plan's palette: background `#0E1116`, panels `#171C24`, text `#E8EDF2`, blue accent `#0F73BF`; reserve red for mistakes. Keep the map full-bleed behind floating panels. In the actual layout, let the map resize with the window and preserve its coordinate aspect ratio. The detail panel and layer panel should be collapsible so they do not permanently steal map area.

## Use

See [../docs/ASSET_AND_UI_GUIDE.md](../docs/ASSET_AND_UI_GUIDE.md) for the asset register, source links, licence obligations, and the layer-by-layer map design recommendation.
