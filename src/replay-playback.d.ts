export interface TimedReplaySnapshot { time_seconds: number }
export function findSnapshotIndexAtOrBefore(snapshots: readonly TimedReplaySnapshot[], timeSeconds: number): number;
export interface ReplayPlayerPosition { slot: number; x: number | null; y: number | null }
export function interpolatePlayerPositions<T extends ReplayPlayerPosition>(
  snapshots: readonly (TimedReplaySnapshot & { players: readonly T[] })[],
  timeSeconds: number,
): T[];
export function advanceReplayTime(currentTime: number, elapsedWallSeconds: number, speed: number, endTime: number): number;
