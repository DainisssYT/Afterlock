export function findSnapshotIndexAtOrBefore(snapshots, timeSeconds) {
  if (!Array.isArray(snapshots) || snapshots.length === 0 || !Number.isFinite(timeSeconds)) return -1;
  let low = 0;
  let high = snapshots.length - 1;
  let result = -1;
  while (low <= high) {
    const middle = low + Math.floor((high - low) / 2);
    const snapshotTime = snapshots[middle]?.time_seconds;
    if (!Number.isFinite(snapshotTime)) {
      throw new TypeError("Every replay snapshot must have a finite time_seconds value.");
    }
    if (snapshotTime <= timeSeconds) {
      result = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return result;
}

export function interpolatePlayerPositions(snapshots, timeSeconds) {
  const index = findSnapshotIndexAtOrBefore(snapshots, timeSeconds);
  if (index < 0) return [];

  const current = snapshots[index];
  const next = snapshots[index + 1];
  if (!next || next.time_seconds <= current.time_seconds || timeSeconds <= current.time_seconds) {
    return current.players;
  }

  const progress = Math.max(0, Math.min(1,
    (timeSeconds - current.time_seconds) / (next.time_seconds - current.time_seconds),
  ));
  const nextBySlot = new Map(next.players.map(player => [player.slot, player]));

  return current.players.map(player => {
    const later = nextBySlot.get(player.slot);
    if (!hasPosition(player) || !hasPosition(later)) return player;
    return {
      ...player,
      x: player.x + (later.x - player.x) * progress,
      y: player.y + (later.y - player.y) * progress,
      ...(Object.prototype.hasOwnProperty.call(player, "z")
        ? {
            z: Number.isFinite(player.z) && Number.isFinite(later.z)
              ? player.z + (later.z - player.z) * progress
              : player.z ?? null,
          }
        : {}),
    };
  });
}

export function interpolateMapObjects(snapshots, timeSeconds) {
  const index = findSnapshotIndexAtOrBefore(snapshots, timeSeconds);
  if (index < 0) return [];

  const current = snapshots[index];
  const next = snapshots[index + 1];
  if (!next || next.time_seconds <= current.time_seconds || timeSeconds <= current.time_seconds) {
    return current.objects;
  }

  const progress = Math.max(0, Math.min(1,
    (timeSeconds - current.time_seconds) / (next.time_seconds - current.time_seconds),
  ));
  const nextByIdentity = new Map(
    next.objects.map(object => [object.entity_index + ":" + object.entity_serial, object]),
  );
  return current.objects.map(object => {
    const later = nextByIdentity.get(object.entity_index + ":" + object.entity_serial);
    if (!later) return object;
    return {
      ...object,
      x: object.x + (later.x - object.x) * progress,
      y: object.y + (later.y - object.y) * progress,
      z: object.z + (later.z - object.z) * progress,
      team_num: later.team_num ?? object.team_num,
      health: later.health ?? object.health,
      max_health: later.max_health ?? object.max_health,
    };
  });
}

export function advanceReplayTime(currentTime, elapsedWallSeconds, speed, endTime) {
  if (![currentTime, elapsedWallSeconds, speed, endTime].every(Number.isFinite) ||
      elapsedWallSeconds < 0 || speed <= 0 || endTime < 0) {
    throw new RangeError("Playback time, elapsed time, speed and duration must be valid.");
  }
  return Math.min(endTime, Math.max(0, currentTime) + elapsedWallSeconds * speed);
}

function hasPosition(player) {
  return player && Number.isFinite(player.x) && Number.isFinite(player.y);
}
