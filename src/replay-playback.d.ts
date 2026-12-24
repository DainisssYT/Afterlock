export interface TimedReplaySnapshot { time_seconds: number }
export function clearReplayInterpolationCache(): void;
export function findSnapshotIndexAtOrBefore(snapshots: readonly TimedReplaySnapshot[], timeSeconds: number): number;
export interface ReplayPlayerPosition { slot: number; x: number | null; y: number | null }
export function isContinuousPlayerSegment(a: ReplayPlayerPosition | undefined, b: ReplayPlayerPosition | undefined, dt: number): boolean;
export function playerTrailSegments(
  snapshots: readonly (TimedReplaySnapshot & { players: readonly (ReplayPlayerPosition & { is_stale?: boolean })[] })[],
  fromIndex: number, toIndex: number, startTime: number, endTime: number,
  radius: number, viewport: { x: number; y: number; width: number; height: number },
): Array<{ slot: number; from: { x: number; y: number }; to: { x: number; y: number } }>;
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
  yaw_radians?: number | null;
}
export interface TimedMapObjectSnapshot extends TimedReplaySnapshot {
  objects: readonly ReplayMapObject[];
}
export function interpolateMapObjects(
  snapshots: readonly TimedMapObjectSnapshot[],
  timeSeconds: number,
): ReplayMapObject[];
export function annotateMapObjectFacing(snapshots: TimedMapObjectSnapshot[]): void;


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
export function indexStaticMapMarkerRemovals(
  markers: readonly StaticMapMarker[],
  destroyedProps: readonly DestroyedMapPropEvent[],
  maxDistance?: number,
): Array<{ index: number; time_seconds: number }>;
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

export interface ReplayProjectileEvent {
  tick: number;
  time_seconds: number;
  kind: "fire" | "impact";
  start_x: number;
  start_y: number;
  start_z: number;
  end_x: number;
  end_y: number;
  end_z: number;
  shooter_entity_index: number | null;
  shot_id: number | null;
  bullet_count: number | null;
  damage: number | null;
  travel_time_seconds: number;
  fired_from_gun: boolean;
  ability_as_bullet: boolean;
  is_estimated_path: boolean;
}
export interface VisibleReplayProjectileEvent extends ReplayProjectileEvent {
  progress: number;
  alpha: number;
}
export function projectilesVisibleAtTime(
  events: readonly ReplayProjectileEvent[],
  timeSeconds: number,
): VisibleReplayProjectileEvent[];

export interface ReplayAbilityEvent {
  tick: number;
  time_seconds: number;
  event_kind: "used" | "notify";
  actor_entity_index: number | null;
  player_entity_index: number | null;
  victim_entity_index: number | null;
  ability_id: number | null;
  ability_name: string | null;
  status_impact: number | null;
}
export interface VisibleReplayAbilityEvent extends ReplayAbilityEvent {
  alpha: number;
}
export function abilityEventsVisibleAtTime(
  events: readonly ReplayAbilityEvent[],
  timeSeconds: number,
): VisibleReplayAbilityEvent[];
