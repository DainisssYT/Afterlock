# Stage 0 — ten-value in-game comparison worksheet

This file is a blank template. Make a private local copy when testing your replay. **Do not commit a filled-in copy**: parser positions, match-state values and the original replay are private gameplay data.

## How to use it

1. Run Afterlock with the same replay open in Deadlock's replay viewer.
2. Use the Player Snapshot Inspector slider to pick a time and note its parser tick.
3. Compare the same player and moment with the in-game HUD / replay view.
4. Record the parser value and the value visible in the game. Use the same units and rounding.
5. Mark PASS only when both values match. Mark unclear values as NEEDS REVIEW, not PASS.

The inspector's player slots are anonymous 1–12. Hero IDs and team numbers are numeric. World X/Y are Source 2 Hammer coordinates; they are not yet transformed into positions on the minimap image. Current currency and spent currency are separate fields; do not subtract them unless the game's display meaning has been confirmed.

## Comparison rows

| # | Match time | Tick | Player slot | Field | Parser value | In-game value | Result | Notes |
|---:|---|---:|---:|---|---|---|---|---|
| 1 | | | | | | | | |
| 2 | | | | | | | | |
| 3 | | | | | | | | |
| 4 | | | | | | | | |
| 5 | | | | | | | | |
| 6 | | | | | | | | |
| 7 | | | | | | | | |
| 8 | | | | | | | | |
| 9 | | | | | | | | |
| 10 | | | | | | | | |

## Completion rule

Stage 0's player-data gate is complete only when ten independent values at known moments have been checked and match. The position-to-map transform is a separate check: confirm the same hero's location at five chosen moments on the actual map image/geometry before starting the Stage 1 map implementation.

Do not enter player names, Steam IDs, match IDs or account data in this worksheet.
