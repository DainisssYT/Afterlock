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

// A replay may omit a player for a while or reuse a slot after a teleport.
// Interpolating across that break creates a false movement and a map wide trail.
export function isContinuousPlayerSegment(a, b, dt) {
  return !!a && !!b && !a.is_stale && !b.is_stale && dt > 0 && dt <= 3.5 &&
    hasPosition(a) && hasPosition(b) &&
    Math.hypot(b.x - a.x, b.y - a.y) <= Math.max(800, dt * 4500);
}

// Return world map coordinates for visible player trail segments. Kept pure
// so trail clipping and discontinuities can be checked independently of canvas.
export function playerTrailSegments(snapshots, fromIndex, toIndex, startTime, endTime, radius, viewport) {
  if (!Array.isArray(snapshots) || !snapshots.length || !Number.isFinite(radius) || radius <= 0 ||
      ![startTime, endTime].every(value => typeof value === "number" && !Number.isNaN(value)) ||
      ![viewport?.x, viewport?.y, viewport?.width, viewport?.height].every(Number.isFinite) ||
      endTime <= startTime || viewport.width <= 0 || viewport.height <= 0) return [];
  const project = (x, y) => ({
    x: viewport.x + (x + radius) / (2 * radius) * viewport.width,
    y: viewport.y + (radius - y) / (2 * radius) * viewport.height,
  });
  const lines = [];
  for (let i = Math.max(1, fromIndex + 1); i <= toIndex && i < snapshots.length; i++) {
    const before = snapshots[i - 1], after = snapshots[i];
    const dt = after.time_seconds - before.time_seconds;
    if (!Number.isFinite(dt) || dt <= 0 || after.time_seconds <= startTime || before.time_seconds >= endTime) continue;
    const lo = Math.max(0, (startTime - before.time_seconds) / dt);
    const hi = Math.min(1, (endTime - before.time_seconds) / dt);
    if (!(hi > lo)) continue;
    const previous = new Map(before.players.map((player) => [player.slot, player]));
    for (const player of after.players) {
      const prior = previous.get(player.slot);
      if (!isContinuousPlayerSegment(prior, player, dt)) continue;
      const x = prior.x, y = prior.y, dx = player.x - x, dy = player.y - y;
      lines.push({ slot: player.slot, from: project(x + dx * lo, y + dy * lo),
        to: project(x + dx * hi, y + dy * hi) });
    }
  }
  return lines;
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
  const pairs = interpolationPairs(current, next, "players", player => player.slot);

  return current.players.map((player, index) => {
    const later = pairs[index];
    if (!isContinuousPlayerSegment(player, later, next.time_seconds - current.time_seconds)) return player;
    if (player.x === later.x && player.y === later.y && player.z === later.z) return player;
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
  const pairs = interpolationPairs(
    current, next, "objects", object => object.entity_index + ":" + object.entity_serial,
  );
  return current.objects.map((object, index) => {
    const later = pairs[index];
    if (!later || (object.x === later.x && object.y === later.y && object.z === later.z)) return object;
    const yaw = Number.isFinite(object.yaw_radians) && Number.isFinite(later.yaw_radians)
      ? object.yaw_radians + Math.atan2(Math.sin(later.yaw_radians - object.yaw_radians),
          Math.cos(later.yaw_radians - object.yaw_radians)) * progress
      : object.yaw_radians;
    return {
      ...object,
      x: object.x + (later.x - object.x) * progress,
      y: object.y + (later.y - object.y) * progress,
      z: object.z + (later.z - object.z) * progress,
      ...(Number.isFinite(yaw) ? { yaw_radians: yaw } : {}),
    };
  });
}

// Map samples do not currently include actor facing. Derive a stable heading
// from movement, retaining it while the actor stands still. Run once after
// loading so playback and seeking produce the same result.
export function annotateMapObjectFacing(snapshots) {
  const movingKinds = new Set(["trooper", "neutral", "guardian", "walker", "base_guardian", "patron", "mid_boss"]);
  const tracks = new Map();
  for (const snapshot of snapshots) {
    const time = snapshot.time_seconds;
    for (const object of snapshot.objects) {
      if (!movingKinds.has(object.kind) || object.is_stale ||
          ![time, object.x, object.y].every(Number.isFinite)) {
        object.yaw_radians = null;
        continue;
      }
      const key = object.entity_index + ":" + object.entity_serial;
      let track = tracks.get(key);
      if (!track || time <= track.seen || time - track.seen > 1.5) {
        track = { x: object.x, y: object.y, time, seen: time, yaw: null };
        tracks.set(key, track);
      } else {
        const dx = object.x - track.x, dy = object.y - track.y;
        const distance = Math.hypot(dx, dy);
        const elapsed = Math.max(0.1, time - track.time);
        if (distance > 1000 || distance / elapsed > 4500) {
          // A teleport or a reused entity must not turn toward the old position.
          track.yaw = null;
          track.x = object.x; track.y = object.y; track.time = time;
        } else if (distance >= 5) {
          const heading = Math.atan2(dy, dx);
          track.yaw = track.yaw === null ? heading : track.yaw +
            Math.atan2(Math.sin(heading - track.yaw), Math.cos(heading - track.yaw)) * 0.5;
          track.x = object.x; track.y = object.y; track.time = time;
        }
        track.seen = time;
      }
      object.yaw_radians = track.yaw;
    }
  }
}

// Replay snapshots are immutable after loading. Reuse entity matches across
// frames so interpolation only computes positions while the playhead moves.
const pairCache = { players: null, objects: null };
export function clearReplayInterpolationCache() {
  pairCache.players = null;
  pairCache.objects = null;
}

function interpolationPairs(current, next, field, identity) {
  const cached = pairCache[field];
  if (cached?.current === current && cached.next === next) return cached.pairs;
  const nextByIdentity = new Map(next[field].map(item => [identity(item), item]));
  const pairs = current[field].map(item => nextByIdentity.get(identity(item)));
  pairCache[field] = { current, next, pairs };
  return pairs;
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

// Match each destruction once. The spatial buckets avoid comparing every
// destroyed prop with every map placement when a replay is loaded.
export function indexStaticMapMarkerRemovals(markers, destroyedProps, maxDistance = 256) {
  if (!Array.isArray(markers) || !Array.isArray(destroyedProps) ||
      !Number.isFinite(maxDistance) || maxDistance < 0) return [];
  const cellSize = maxDistance || 1;
  const buckets = new Map();
  for (let index = 0; index < markers.length; index += 1) {
    const marker = markers[index];
    if (!BREAKABLE_STATIC_KINDS.has(marker?.kind) ||
        !Number.isFinite(marker.x) || !Number.isFinite(marker.y)) continue;
    const key = Math.floor(marker.x / cellSize) + ":" + Math.floor(marker.y / cellSize);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(index);
  }
  const removed = new Set();
  const removals = [];
  const maxDistanceSquared = maxDistance * maxDistance;
  const events = destroyedProps
    .filter(event => Number.isFinite(event?.time_seconds) &&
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
    const cellX = Math.floor(event.x / cellSize);
    const cellY = Math.floor(event.y / cellSize);
    for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
      for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
        const x = cellX + offsetX;
        const y = cellY + offsetY;
        for (const index of buckets.get(x + ":" + y) ?? []) {
          const marker = markers[index];
          if (removed.has(index) || !allowedKinds.has(marker.kind)) continue;
          const dx = marker.x - event.x;
          const dy = marker.y - event.y;
          const distanceSquared = dx * dx + dy * dy;
          if (distanceSquared < nearestDistanceSquared ||
              (distanceSquared === nearestDistanceSquared && index > nearest)) {
            nearest = index;
            nearestDistanceSquared = distanceSquared;
          }
        }
      }
    }
    if (nearest >= 0) {
      removed.add(nearest);
      removals.push({ index: nearest, time_seconds: event.time_seconds });
    }
  }
  return removals;
}

export function visibleStaticMapMarkers(markers, destroyedProps, timeSeconds, maxDistance = 256) {
  if (!Array.isArray(markers)) return [];
  if (!Number.isFinite(timeSeconds)) return markers;
  const removed = new Set(indexStaticMapMarkerRemovals(markers, destroyedProps, maxDistance)
    .filter(removal => removal.time_seconds <= timeSeconds)
    .map(removal => removal.index));
  return removed.size ? markers.filter((_marker, index) => !removed.has(index)) : markers;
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
