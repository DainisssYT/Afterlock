export interface TimedReplaySnapshot { time_seconds: number }
export function findSnapshotIndexAtOrBefore(snapshots: readonly TimedReplaySnapshot[], timeSeconds: number): number;
export interface ReplayPlayerPosition { slot: number; x: number | null; y: number | null }
export function interpolatePlayerPositions<T extends ReplayPlayerPosition>(
  snapshots: readonly (TimedReplaySnapshot & { players: readonly T[] })[],
  timeSeconds: number,
): T[];
export function advanceReplayTime(currentTime: number, elapsedWallSeconds: number, speed: number, endTime: number): number;

export interface ReplayMapObject {
  entity_index: number;
  entity_serial: number;
  kind: string;
  x: number;
  y: number;
  z: number;
  team_num: number | null;
  is_stale: boolean;
  health: number | null;
  max_health: number | null;
}
export interface TimedMapObjectSnapshot extends TimedReplaySnapshot {
  objects: readonly ReplayMapObject[];
}
export function interpolateMapObjects(
  snapshots: readonly TimedMapObjectSnapshot[],
  timeSeconds: number,
): ReplayMapObject[];


export interface StaticMapMarker {
  kind: string;
  x: number;
  y: number;
  z?: number;
  team?: number | null;
}
export interface DestroyedMapPropEvent {
  class_name?: string;
  time_seconds: number;
  x: number;
  y: number;
}
export function visibleStaticMapMarkers<T extends StaticMapMarker>(
  markers: readonly T[],
  destroyedProps: readonly DestroyedMapPropEvent[],
  timeSeconds: number,
  maxDistance?: number,
): T[];

export interface PlayerDeathEvent {
  tick: number;
  time_seconds: number;
  x: number;
  y: number;
  z: number | null;
}
export function estimateElevationBaseline(
  playerSnapshots: readonly (TimedReplaySnapshot & { players: readonly { z: number | null }[] })[],
): number | null;
export function scaleForElevation(z: number | null, baseline: number | null): number;
export function filterPlausibleDeathEvents(
  events: readonly PlayerDeathEvent[],
  playerSnapshots: readonly (TimedReplaySnapshot & { players: readonly ReplayPlayerPosition[] })[],
  maxDistance?: number,
): PlayerDeathEvent[];
export interface ReplayCampTimer {
  x: number;
  y: number;
  z: number;
  is_mid_boss: boolean;
  next_spawn_game_time: number | null;
  seconds_until_spawn: number | null;
}
export interface TimedCampTimerSnapshot extends TimedReplaySnapshot {
  game_time_seconds: number | null;
  mid_boss_next_spawn_game_time?: number | null;
  camp_timers: readonly Omit<ReplayCampTimer, "seconds_until_spawn">[];
}
export function getCampTimersAtTime(
  snapshots: readonly TimedCampTimerSnapshot[],
  timeSeconds: number,
  midBossPosition?: { x: number; y: number } | null,
): ReplayCampTimer[];
