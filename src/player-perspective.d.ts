
import type { ReplayPlayerPosition, TimedReplaySnapshot } from "./replay-playback.js";

export interface PlayerPerspectiveSample extends ReplayPlayerPosition {
  entity_index: number | null;
  controller_entity_index: number | null;
  hero_id: number | null;
  z: number | null;
  camera_pitch: number | null;
  camera_yaw: number | null;
  camera_roll: number | null;
  camera_height: number | null;
  health: number | null;
  max_health: number | null;
  is_stale: boolean;
}
export function interpolatePlayerPerspective(
  snapshots: readonly (TimedReplaySnapshot & { players: readonly PlayerPerspectiveSample[] })[],
  timeSeconds: number,
  slot: number,
  positions?: readonly PlayerPerspectiveSample[],
): PlayerPerspectiveSample | null;
export interface PerspectiveCamera {
  x: number;
  y: number;
  z: number;
  camera_pitch: number;
  camera_yaw: number;
  camera_roll?: number | null;
}
export interface PerspectivePoint {
  x: number;
  y: number;
  z: number;
}
export interface PerspectiveViewport {
  width: number;
  height: number;
}
export type PerspectiveProjector = (point: PerspectivePoint) => { x: number; y: number; depth: number } | null;
export function createPerspectiveProjector(
  camera: PerspectiveCamera, viewport: PerspectiveViewport, fieldOfView?: number,
): PerspectiveProjector;
export function projectPerspectivePoint(
  camera: PerspectiveCamera,
  point: PerspectivePoint,
  viewport: PerspectiveViewport,
  fieldOfView?: number,
): { x: number; y: number; depth: number } | null;

