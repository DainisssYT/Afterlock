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



const BREAKABLE_STATIC_KINDS = new Set([
  "wooden_crate",
  "metal_crate",
  "crate",
  "golden_statue",
  "breakable",
]);

// Map asset placements and replay entity origins can differ slightly. Only
// match a nearby breakable placement, choosing the closest remaining marker.
export function visibleStaticMapMarkers(markers, destroyedProps, timeSeconds, maxDistance = 256) {
  if (!Array.isArray(markers) || markers.length === 0 ||
      !Array.isArray(destroyedProps) || destroyedProps.length === 0 ||
      !Number.isFinite(timeSeconds) || !Number.isFinite(maxDistance) || maxDistance < 0) {
    return Array.isArray(markers) ? markers : [];
  }

  const candidates = markers
    .map((marker, index) => ({ marker, index }))
    .filter(({ marker }) => BREAKABLE_STATIC_KINDS.has(marker?.kind) &&
      Number.isFinite(marker.x) && Number.isFinite(marker.y));
  const removed = new Set();
  const maxDistanceSquared = maxDistance * maxDistance;
  const events = destroyedProps
    .filter(event => Number.isFinite(event?.time_seconds) &&
      event.time_seconds <= timeSeconds &&
      Number.isFinite(event.x) && Number.isFinite(event.y))
    .slice()
    .sort((left, right) => left.time_seconds - right.time_seconds);

  for (const event of events) {
    const allowedKinds = event.class_name === "CCitadel_Nano_Predatory_Statue"
      ? new Set(["golden_statue"])
      : ["CCitadel_BreakableProp", "CItemCrate", "CBreakableProp", "CBreakable"].includes(event.class_name)
        ? new Set(["wooden_crate", "metal_crate", "crate", "breakable"])
        : BREAKABLE_STATIC_KINDS;
    let nearest = -1;
    let nearestDistanceSquared = maxDistanceSquared;
    for (const { marker, index } of candidates) {
      if (removed.has(index) || !allowedKinds.has(marker.kind)) continue;
      const dx = marker.x - event.x;
      const dy = marker.y - event.y;
      const distanceSquared = dx * dx + dy * dy;
      if (distanceSquared <= nearestDistanceSquared) {
        nearest = index;
        nearestDistanceSquared = distanceSquared;
      }
    }
    if (nearest >= 0) removed.add(nearest);
  }

  return markers.filter((_marker, index) => !removed.has(index));
}

function hasPosition(player) {
  return player && Number.isFinite(player.x) && Number.isFinite(player.y);
}


/**
 * Estimate a replay-relative ground reference from the lower decile of player
 * Z samples. This is only a visual reference; it does not identify real floors.
 */
export function estimateElevationBaseline(playerSnapshots) {
  if (!Array.isArray(playerSnapshots)) return null;
  const heights = [];
  for (const snapshot of playerSnapshots) {
    for (const player of snapshot?.players ?? []) {
      if (Number.isFinite(player?.z)) heights.push(player.z);
    }
  }
  if (heights.length < 10) return null;
  heights.sort((a, b) => a - b);
  return heights[Math.floor((heights.length - 1) * 0.1)];
}

export function scaleForElevation(z, baseline) {
  if (!Number.isFinite(z) || !Number.isFinite(baseline)) return 1;
  return Math.max(0.75, Math.min(1.35, 1 + (z - baseline) / 4096));
}

/**
 * Keep death markers only when their legacy-event victim coordinate agrees
 * with a sampled player position near the same replay timestamp.
 */
export function filterPlausibleDeathEvents(events, playerSnapshots, maxDistance = 1024) {
  if (!Array.isArray(events) || !Array.isArray(playerSnapshots) ||
      !Number.isFinite(maxDistance) || maxDistance < 0) return [];
  return events.filter(event => {
    if (!Number.isFinite(event?.time_seconds) ||
        !Number.isFinite(event?.x) || !Number.isFinite(event?.y)) return false;
    const players = interpolatePlayerPositions(playerSnapshots, event.time_seconds);
    return players.some(player => hasPosition(player) &&
      Math.hypot(player.x - event.x, player.y - event.y) <= maxDistance);
  });
}

/**
 * Resolve absolute game-time camp spawn clocks against the replay's sampled
 * game clock. This keeps countdowns paused when the game clock itself pauses.
 */
export function getCampTimersAtTime(snapshots, timeSeconds, midBossPosition = null) {
  const index = findSnapshotIndexAtOrBefore(snapshots, timeSeconds);
  if (index < 0) return [];
  const current = snapshots[index];
  const next = snapshots[index + 1];
  let gameTime = Number.isFinite(current?.game_time_seconds)
    ? current.game_time_seconds
    : null;
  if (gameTime !== null && next &&
      Number.isFinite(next.game_time_seconds) &&
      next.time_seconds > current.time_seconds &&
      timeSeconds > current.time_seconds) {
    const progress = Math.max(0, Math.min(1,
      (timeSeconds - current.time_seconds) / (next.time_seconds - current.time_seconds),
    ));
    gameTime += (next.game_time_seconds - gameTime) * progress;
  }
  if (gameTime === null) return [];
  const timers = (current.camp_timers ?? []).map(timer => ({
    ...timer,
    seconds_until_spawn: Number.isFinite(timer?.next_spawn_game_time)
      ? Math.max(0, timer.next_spawn_game_time - gameTime)
      : null,
  }));
  if (midBossPosition &&
      Number.isFinite(midBossPosition.x) && Number.isFinite(midBossPosition.y) &&
      Number.isFinite(current?.mid_boss_next_spawn_game_time)) {
    timers.push({
      x: midBossPosition.x,
      y: midBossPosition.y,
      z: 0,
      is_mid_boss: true,
      next_spawn_game_time: current.mid_boss_next_spawn_game_time,
      seconds_until_spawn: Math.max(0, current.mid_boss_next_spawn_game_time - gameTime),
    });
  }
  return timers;
}

function lowerBoundTimedEvents(events, minimumTime) {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (events[middle].time_seconds < minimumTime) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function projectilesVisibleAtTime(events, timeSeconds) {
  if (!Array.isArray(events) || !Number.isFinite(timeSeconds)) return [];
  const first = lowerBoundTimedEvents(events, timeSeconds - 0.75);
  const visible = [];
  for (let index = first; index < events.length && events[index].time_seconds <= timeSeconds; index += 1) {
    const event = events[index];
    const age = timeSeconds - event.time_seconds;
    if (event.kind === "fire") {
      const duration = Number.isFinite(event.travel_time_seconds)
        ? Math.max(0.04, Math.min(0.75, event.travel_time_seconds))
        : 0.16;
      if (age <= duration) {
        visible.push({
          ...event,
          progress: Math.max(0, Math.min(1, age / duration)),
          alpha: 1,
        });
      }
    } else if (event.kind === "impact" && age <= 0.45) {
      visible.push({
        ...event,
        progress: 1,
        alpha: Math.max(0, 1 - age / 0.45),
      });
    }
  }
  return visible;
}

export function abilityEventsVisibleAtTime(events, timeSeconds) {
  if (!Array.isArray(events) || !Number.isFinite(timeSeconds)) return [];
  const first = lowerBoundTimedEvents(events, timeSeconds - 0.9);
  const visible = [];
  for (let index = first; index < events.length && events[index].time_seconds <= timeSeconds; index += 1) {
    const event = events[index];
    const age = timeSeconds - event.time_seconds;
    if (age <= 0.9) {
      visible.push({
        ...event,
        alpha: Math.max(0, 1 - age / 0.9),
      });
    }
  }
  return visible;
}
