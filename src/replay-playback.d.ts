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


export interface StaticMapMarker {
  kind: string;
  x: number;
  y: number;
  z?: number;
  team?: number | null;
}
export interface DestroyedMapPropEvent {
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
