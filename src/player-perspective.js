
import { findSnapshotIndexAtOrBefore, interpolatePlayerPositions } from "./replay-playback.js";

function interpolateOptional(start, end, progress) {
  if (Number.isFinite(start) && Number.isFinite(end)) {
    return start + (end - start) * progress;
  }
  if (Number.isFinite(start)) return start;
  if (Number.isFinite(end)) return end;
  return null;
}

function normalizeDegrees(value) {
  return ((value + 180) % 360 + 360) % 360 - 180;
}

function interpolateAngle(start, end, progress) {
  if (!Number.isFinite(start)) return Number.isFinite(end) ? end : null;
  if (!Number.isFinite(end)) return start;
  const delta = normalizeDegrees(end - start);
  return normalizeDegrees(start + delta * progress);
}

export function interpolatePlayerPerspective(snapshots, timeSeconds, slot, positions = null) {
  if (!Array.isArray(snapshots) || !Number.isFinite(timeSeconds) ||
      !Number.isInteger(slot) || slot < 0) return null;
  const index = findSnapshotIndexAtOrBefore(snapshots, timeSeconds);
  if (index < 0) return null;

  const current = snapshots[index];
  const currentPlayer = current.players.find(player => player.slot === slot);
  if (!currentPlayer) return null;

  const next = snapshots[index + 1];
  let progress = 0;
  let nextPlayer = null;
  if (next && next.time_seconds > current.time_seconds && timeSeconds > current.time_seconds) {
    progress = Math.max(0, Math.min(1,
      (timeSeconds - current.time_seconds) / (next.time_seconds - current.time_seconds),
    ));
    nextPlayer = next.players.find(player => player.slot === slot) ?? null;
  }

  const interpolatedPosition = (positions ?? interpolatePlayerPositions(snapshots, timeSeconds))
    .find(player => player.slot === slot);

  return {
    ...(interpolatedPosition ?? currentPlayer),
    camera_pitch: interpolateOptional(
      currentPlayer.camera_pitch,
      nextPlayer?.camera_pitch,
      progress,
    ),
    camera_yaw: interpolateAngle(
      currentPlayer.camera_yaw,
      nextPlayer?.camera_yaw,
      progress,
    ),
    camera_roll: interpolateAngle(
      currentPlayer.camera_roll,
      nextPlayer?.camera_roll,
      progress,
    ),
    camera_height: interpolateOptional(
      currentPlayer.camera_height,
      nextPlayer?.camera_height,
      progress,
    ),
  };
}

/**
 * Project a Hammer-world point into a compact perspective viewport.
 * Source 2 camera angles are pitch/yaw/roll in degrees; positive pitch looks down.
 */
export function projectPerspectivePoint(camera, point, viewport, fieldOfView = 74) {
  return createPerspectiveProjector(camera, viewport, fieldOfView)(point);
}

// The camera is shared by every vertex in a frame. Compute its basis once.
export function createPerspectiveProjector(camera, viewport, fieldOfView = 74) {
  if (!camera || !viewport ||
      ![camera.x, camera.y, camera.z, camera.camera_pitch, camera.camera_yaw,
        viewport.width, viewport.height, fieldOfView]
        .every(Number.isFinite) ||
      viewport.width <= 0 || viewport.height <= 0 ||
      fieldOfView <= 1 || fieldOfView >= 179) return () => null;

  const yaw = camera.camera_yaw * Math.PI / 180;
  const pitch = camera.camera_pitch * Math.PI / 180;
  const sinYaw = Math.sin(yaw), cosYaw = Math.cos(yaw);
  const sinPitch = Math.sin(pitch), cosPitch = Math.cos(pitch);
  const roll = (Number.isFinite(camera.camera_roll) ? camera.camera_roll : 0) * Math.PI / 180;
  const sinRoll = Math.sin(roll), cosRoll = Math.cos(roll);
  const focalLength = Math.min(viewport.width, viewport.height) /
    (2 * Math.tan(fieldOfView * Math.PI / 360));
  return point => {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
        !Number.isFinite(point.z)) return null;
    const dx = point.x - camera.x;
    const dy = point.y - camera.y;
    const dz = point.z - camera.z;
    const right = sinYaw * dx - cosYaw * dy;
    const forward = cosYaw * dx + sinYaw * dy;
    const cameraUp = cosPitch * dz + sinPitch * forward;
    const depth = cosPitch * forward - sinPitch * dz;
    if (!Number.isFinite(depth) || depth <= 24) return null;
    const rolledRight = right * cosRoll - cameraUp * sinRoll;
    const rolledUp = right * sinRoll + cameraUp * cosRoll;
    const x = viewport.width / 2 + focalLength * rolledRight / depth;
    const y = viewport.height * 0.52 - focalLength * rolledUp / depth;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y, depth };
  };
}

