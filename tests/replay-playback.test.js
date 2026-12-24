import test from "node:test";
import assert from "node:assert/strict";
import { advanceReplayTime, findSnapshotIndexAtOrBefore, interpolateMapObjects, interpolatePlayerPositions, playerTrailSegments, visibleStaticMapMarkers } from "../src/replay-playback.js";

const snapshots = [0, 1, 2, 4, 7].map(time_seconds => ({ time_seconds }));

test("timeline selection handles empty data and time before the first sample", () => {
  assert.equal(findSnapshotIndexAtOrBefore([], 0), -1);
  assert.equal(findSnapshotIndexAtOrBefore(snapshots, -0.01), -1);
  assert.equal(findSnapshotIndexAtOrBefore(null, 1), -1);
});

test("timeline selection returns exact snapshots at exact timestamps", () => {
  assert.equal(findSnapshotIndexAtOrBefore(snapshots, 0), 0);
  assert.equal(findSnapshotIndexAtOrBefore(snapshots, 2), 2);
  assert.equal(findSnapshotIndexAtOrBefore(snapshots, 7), 4);
});

test("timeline selection chooses the last snapshot at or before in-between times", () => {
  assert.equal(findSnapshotIndexAtOrBefore(snapshots, 3.99), 2);
  assert.equal(findSnapshotIndexAtOrBefore(snapshots, 6.999), 3);
});

test("timeline selection stays on the final snapshot after replay end", () => {
  assert.equal(findSnapshotIndexAtOrBefore(snapshots, 999), 4);
});

test("duplicate timestamps select the last matching snapshot", () => {
  assert.equal(findSnapshotIndexAtOrBefore([
    { time_seconds: 0 }, { time_seconds: 1 }, { time_seconds: 1 }, { time_seconds: 2 },
  ], 1), 2);
});

test("invalid timestamps are handled safely", () => {
  assert.equal(findSnapshotIndexAtOrBefore(snapshots, NaN), -1);
  assert.throws(() => findSnapshotIndexAtOrBefore([{ time_seconds: NaN }], 1), TypeError);
});

test("player positions interpolate continuously between one-second samples", () => {
  const samples = [
    { time_seconds: 0, players: [{ slot: 1, x: 0, y: 10, health: 100 }] },
    { time_seconds: 1, players: [{ slot: 1, x: 100, y: 30, health: 90 }] },
  ];
  assert.deepEqual(interpolatePlayerPositions(samples, 0.5), [
    { slot: 1, x: 50, y: 20, health: 100 },
  ]);
  assert.deepEqual(interpolatePlayerPositions(samples, 1), samples[1].players);
});

test("player interpolation rejects slot jumps and stale positions", () => {
  const samples = [
    { time_seconds: 0, players: [{ slot: 1, x: 0, y: 0, is_stale: false }] },
    { time_seconds: 1, players: [{ slot: 1, x: 5000, y: 0, is_stale: false }] },
  ];
  assert.equal(interpolatePlayerPositions(samples, 0.5)[0].x, 0);
  samples[1].players[0].x = 100;
  samples[1].players[0].is_stale = true;
  assert.equal(interpolatePlayerPositions(samples, 0.5)[0].x, 0);
});

test("player trails clip to the selected lifetime and map viewport", () => {
  const samples = [
    { time_seconds: 0, players: [{ slot: 2, x: -100, y: 0, is_stale: false }] },
    { time_seconds: 2, players: [{ slot: 2, x: 100, y: 0, is_stale: false }] },
  ];
  const lines = playerTrailSegments(samples, 0, 1, 0.5, 1.5, 100, {
    x: 10, y: 20, width: 200, height: 100,
  });
  assert.deepEqual(lines, [{
    slot: 2, from: { x: 60, y: 70 }, to: { x: 160, y: 70 },
  }]);
});

test("player trail segments break at stale samples, gaps and teleports", () => {
  const samples = [
    { time_seconds: 0, players: [{ slot: 0, x: 0, y: 0, is_stale: false }] },
    { time_seconds: 1, players: [{ slot: 0, x: 100, y: 0, is_stale: false }] },
    { time_seconds: 2, players: [{ slot: 0, x: 100, y: 0, is_stale: true }] },
    { time_seconds: 3, players: [{ slot: 0, x: 9000, y: 0, is_stale: false }] },
    { time_seconds: 9, players: [{ slot: 0, x: 9100, y: 0, is_stale: false }] },
  ];
  assert.deepEqual(playerTrailSegments(samples, 0, 4, 0, 9, 10000, {
    x: 0, y: 0, width: 100, height: 100,
  }), [{
    slot: 0, from: { x: 50, y: 50 }, to: { x: 50.5, y: 50 },
  }]);
});

test("player trail clipping gives the same result after a backward seek", () => {
  const samples = Array.from({ length: 130 }, (_, i) => ({
    time_seconds: i / 30,
    players: [{ slot: 1, x: i * 10, y: i * 3, is_stale: false }],
  }));
  const view = { x: 0, y: 0, width: 256, height: 256 };
  const expected = playerTrailSegments(samples, 0, 89, 0.5, 2.9, 2000, view);
  playerTrailSegments(samples, 0, 129, 1.5, 4.3, 2000, view);
  assert.deepEqual(playerTrailSegments(samples, 0, 89, 0.5, 2.9, 2000, view), expected);
});

test("player positions interpolate smoothly between denser 30 Hz samples", () => {
  const samples = Array.from({ length: 31 }, (_, index) => ({
    time_seconds: index / 30,
    players: [{ slot: 2, x: index * (100 / 30), y: index * (50 / 30) }],
  }));

  for (const [time, expectedX, expectedY] of [
    [0.05, 5, 2.5],
    [0.455, 45.5, 22.75],
    [0.95, 95, 47.5],
  ]) {
    const [player] = interpolatePlayerPositions(samples, time);
    assert.equal(player.slot, 2);
    assert.ok(Math.abs(player.x - expectedX) < 1e-9);
    assert.ok(Math.abs(player.y - expectedY) < 1e-9);
  }
});

test("player height interpolates with horizontal position when both samples contain Z", () => {
  const samples = [
    { time_seconds: 0, players: [{ slot: 3, x: 0, y: 0, z: 100 }] },
    { time_seconds: 1, players: [{ slot: 3, x: 100, y: 50, z: 300 }] },
  ];
  assert.deepEqual(interpolatePlayerPositions(samples, 0.25), [
    { slot: 3, x: 25, y: 12.5, z: 150 },
  ]);
});

test("missing height remains unknown instead of being treated as ground level", () => {
  const samples = [
    { time_seconds: 0, players: [{ slot: 4, x: 0, y: 0, z: null }] },
    { time_seconds: 1, players: [{ slot: 4, x: 100, y: 50, z: 200 }] },
  ];
  assert.deepEqual(interpolatePlayerPositions(samples, 0.5), [
    { slot: 4, x: 50, y: 25, z: null },
  ]);
});

test("live map objects interpolate smoothly between 10 Hz samples", () => {
  const snapshots = [
    {
      time_seconds: 0,
      objects: [{
        entity_index: 42, entity_serial: 3, kind: "trooper",
        x: 0, y: 10, z: 20, team_num: 2, health: 100, max_health: 100,
      }],
    },
    {
      time_seconds: 0.1,
      objects: [{
        entity_index: 42, entity_serial: 3, kind: "trooper",
        x: 20, y: 30, z: 40, team_num: 2, health: 80, max_health: 100,
      }],
    },
  ];
  assert.deepEqual(interpolateMapObjects(snapshots, 0.05), [{
    entity_index: 42, entity_serial: 3, kind: "trooper",
    x: 10, y: 20, z: 30, team_num: 2, health: 100, max_health: 100,
  }]);
});

test("map object identity includes entity serial so recycled indexes do not interpolate", () => {
  const snapshots = [
    {
      time_seconds: 0,
      objects: [{ entity_index: 12, entity_serial: 1, kind: "urn", x: 10, y: 20, z: 0, team_num: null }],
    },
    {
      time_seconds: 1,
      objects: [{ entity_index: 12, entity_serial: 2, kind: "urn", x: 200, y: 300, z: 0, team_num: null }],
    },
  ];
  assert.deepEqual(interpolateMapObjects(snapshots, 0.5), snapshots[0].objects);
  assert.deepEqual(interpolateMapObjects(snapshots, 1), snapshots[1].objects);
  assert.deepEqual(interpolateMapObjects([], 0), []);
});

test("map entities missing from the next sample are held only until the next sample time", () => {
  const snapshots = [
    { time_seconds: 0, objects: [{ entity_index: 5, entity_serial: 1, kind: "trooper", x: 5, y: 6, z: 0 }] },
    { time_seconds: 0.2, objects: [] },
  ];
  assert.equal(interpolateMapObjects(snapshots, 0.199).length, 1);
  assert.deepEqual(interpolateMapObjects(snapshots, 0.2), []);
});

test("playback speed scales replay seconds independently of display frames", () => {
  assert.equal(advanceReplayTime(10, 0.5, 2, 100), 11);
  assert.equal(advanceReplayTime(10, 0.5, 0.5, 100), 10.25);
  assert.equal(advanceReplayTime(99.9, 0.5, 2, 100), 100);
  assert.throws(() => advanceReplayTime(0, 0.1, 0, 1), RangeError);
});


test("static breakable markers disappear at the confirmed replay destruction time", () => {
  const markers = [
    { kind: "wooden_crate", x: 100, y: 200 },
    { kind: "metal_crate", x: 500, y: 600 },
    { kind: "golden_statue", x: 900, y: 1000 },
  ];
  const destroyed = [
    { time_seconds: 10, x: 100, y: 200 },
    { time_seconds: 20, x: 900, y: 1000 },
  ];

  assert.deepEqual(visibleStaticMapMarkers(markers, destroyed, 9.99), markers);
  assert.deepEqual(visibleStaticMapMarkers(markers, destroyed, 10), [markers[1], markers[2]]);
  assert.deepEqual(visibleStaticMapMarkers(markers, destroyed, 30), [markers[1]]);
});

test("one destruction event removes only its nearest matching static prop", () => {
  const markers = [
    { kind: "wooden_crate", x: 100, y: 100 },
    { kind: "wooden_crate", x: 120, y: 100 },
    { kind: "shop", x: 105, y: 105 },
  ];
  const visible = visibleStaticMapMarkers(markers, [
    { time_seconds: 1, x: 118, y: 101 },
  ], 2);

  assert.deepEqual(visible, [markers[0], markers[2]]);
});

test("destruction events do not remove unrelated interactables or distant props", () => {
  const markers = [
    { kind: "shop", x: 10, y: 10 },
    { kind: "wooden_crate", x: 1000, y: 1000 },
  ];
  const visible = visibleStaticMapMarkers(markers, [
    { time_seconds: 1, x: 10, y: 10 },
    { time_seconds: 1, x: 5000, y: 5000 },
  ], 2);

  assert.deepEqual(visible, markers);
});


test("statue destruction cannot accidentally remove a nearby crate marker", () => {
  const markers = [
    { kind: "wooden_crate", x: 100, y: 100 },
    { kind: "golden_statue", x: 110, y: 100 },
  ];
  const visible = visibleStaticMapMarkers(markers, [
    {
      class_name: "CCitadel_Nano_Predatory_Statue",
      time_seconds: 1,
      x: 101,
      y: 100,
    },
  ], 2);

  assert.deepEqual(visible, [markers[0]]);
});


test("CItemCrate deletion matches only the nearby static box placement", () => {
  const markers = [
    { kind: "wooden_crate", x: 10, y: 10 },
    { kind: "golden_statue", x: 11, y: 10 },
  ];
  assert.deepEqual(visibleStaticMapMarkers(markers, [{
    class_name: "CItemCrate", time_seconds: 1, x: 10, y: 10,
  }], 2), [markers[1]]);
});

test("elevation baseline uses the lower decile and height scaling is bounded", async () => {
  const { estimateElevationBaseline, scaleForElevation } = await import("../src/replay-playback.js");
  const players = Array.from({ length: 20 }, (_, index) => ({
    time_seconds: index,
    players: [{ slot: 1, z: 100 + index * 100 }],
  }));
  assert.equal(estimateElevationBaseline(players), 200);
  assert.equal(scaleForElevation(200, 200), 1);
  assert.ok(scaleForElevation(2500, 200) > 1);
  assert.equal(scaleForElevation(100000, 200), 1.35);
  assert.equal(scaleForElevation(null, 200), 1);
});

test("death map events must match a player position at the event time", async () => {
  const { filterPlausibleDeathEvents } = await import("../src/replay-playback.js");
  const players = [
    { time_seconds: 0, players: [{ slot: 0, x: 100, y: 200 }] },
    { time_seconds: 1, players: [{ slot: 0, x: 200, y: 300 }] },
  ];
  const events = [
    { time_seconds: 0.5, x: 150, y: 250, tick: 32, z: 0 },
    { time_seconds: 0.5, x: 30000, y: 30000, tick: 32, z: 0 },
    { time_seconds: 0.5, x: NaN, y: 250, tick: 32, z: 0 },
  ];
  assert.deepEqual(filterPlausibleDeathEvents(events, players), [events[0]]);
});

test("camp countdown follows game time, including game pauses", async () => {
  const { getCampTimersAtTime } = await import("../src/replay-playback.js");
  const samples = [
    {
      time_seconds: 0, game_time_seconds: 10,
      camp_timers: [{ x: 10, y: 20, z: 0, is_mid_boss: false, next_spawn_game_time: 30 }],
    },
    {
      time_seconds: 10, game_time_seconds: 10,
      camp_timers: [{ x: 10, y: 20, z: 0, is_mid_boss: false, next_spawn_game_time: 30 }],
    },
    {
      time_seconds: 20, game_time_seconds: 20,
      camp_timers: [{ x: 10, y: 20, z: 0, is_mid_boss: false, next_spawn_game_time: 30 }],
    },
  ];
  assert.equal(getCampTimersAtTime(samples, 5)[0].seconds_until_spawn, 20);
  assert.equal(getCampTimersAtTime(samples, 10)[0].seconds_until_spawn, 20);
  assert.equal(getCampTimersAtTime(samples, 15)[0].seconds_until_spawn, 15);
});


test("scalar Mid-Boss spawn clock is mapped to the static Mid-Boss objective", async () => {
  const { getCampTimersAtTime } = await import("../src/replay-playback.js");
  const snapshots = [
    {
      time_seconds: 0,
      game_time_seconds: 90,
      mid_boss_next_spawn_game_time: 120,
      camp_timers: [],
    },
    {
      time_seconds: 10,
      game_time_seconds: 100,
      mid_boss_next_spawn_game_time: 120,
      camp_timers: [],
    },
  ];
  const timers = getCampTimersAtTime(snapshots, 5, { x: 1400, y: -900 });
  assert.equal(timers.length, 1);
  assert.deepEqual(
    { x: timers[0].x, y: timers[0].y, is_mid_boss: timers[0].is_mid_boss },
    { x: 1400, y: -900, is_mid_boss: true },
  );
  assert.equal(timers[0].seconds_until_spawn, 25);
});


test("last-seen map entity state survives interpolation without becoming live", async () => {
  const { interpolateMapObjects } = await import("../src/replay-playback.js");
  const snapshots = [
    {
      time_seconds: 0,
      objects: [{
        entity_index: 42, entity_serial: 3, kind: "trooper",
        x: 100, y: 200, z: 0, team_num: 2,
        is_stale: false, health: 50, max_health: 100,
      }],
    },
    {
      time_seconds: 1,
      objects: [{
        entity_index: 42, entity_serial: 3, kind: "trooper",
        x: 200, y: 300, z: 0, team_num: 2,
        is_stale: true, health: 50, max_health: 100,
      }],
    },
  ];
  const halfway = interpolateMapObjects(snapshots, 0.5);
  assert.equal(halfway.length, 1);
  assert.equal(halfway[0].is_stale, false);
  assert.equal(halfway[0].x, 150);
  assert.equal(interpolateMapObjects(snapshots, 1)[0].is_stale, true);
});

test("players retain their stale last-seen flag through interpolation", () => {
  const snapshots = [
    { time_seconds: 0, players: [{ slot: 1, x: 10, y: 20, is_stale: false }] },
    { time_seconds: 1, players: [{ slot: 1, x: 10, y: 20, is_stale: true }] },
  ];
  assert.equal(interpolatePlayerPositions(snapshots, 1)[0].is_stale, true);
});

test("gunfire tracer moves along its recorded path and disappears after travel time", async () => {
  const { projectilesVisibleAtTime } = await import("../src/replay-playback.js");
  const event = {
    tick: 64, time_seconds: 1, kind: "fire",
    start_x: 0, start_y: 0, start_z: 0,
    end_x: 100, end_y: 50, end_z: 0,
    shooter_entity_index: 42, shot_id: 7, bullet_count: 1, damage: null,
    travel_time_seconds: 0.2, fired_from_gun: true,
    ability_as_bullet: false, is_estimated_path: false,
  };
  assert.deepEqual(projectilesVisibleAtTime([event], 0.99), []);
  const [halfway] = projectilesVisibleAtTime([event], 1.1);
  assert.ok(Math.abs(halfway.progress - 0.5) < 1e-9);
  assert.equal(halfway.end_x, 100);
  assert.deepEqual(projectilesVisibleAtTime([event], 1.21), []);
});

test("observed bullet impact retains its damage value while the hit effect fades", async () => {
  const { projectilesVisibleAtTime } = await import("../src/replay-playback.js");
  const event = {
    tick: 128, time_seconds: 2, kind: "impact",
    start_x: 10, start_y: 20, start_z: 0,
    end_x: 80, end_y: 90, end_z: 0,
    shooter_entity_index: 42, shot_id: null, bullet_count: null, damage: 35,
    travel_time_seconds: 0.12, fired_from_gun: true,
    ability_as_bullet: false, is_estimated_path: false,
  };
  assert.deepEqual(projectilesVisibleAtTime([event], 1.99), []);
  const [hit] = projectilesVisibleAtTime([event], 2.1);
  assert.equal(hit.damage, 35);
  assert.ok(hit.alpha > 0 && hit.alpha < 1);
  assert.deepEqual(projectilesVisibleAtTime([event], 2.46), []);
});

test("ability use and contact notifications appear briefly at their replay times", async () => {
  const { abilityEventsVisibleAtTime } = await import("../src/replay-playback.js");
  const events = [
    {
      tick: 64, time_seconds: 1, event_kind: "used",
      actor_entity_index: 42, player_entity_index: 4, victim_entity_index: null,
      ability_id: null, ability_name: "Dash", status_impact: null,
    },
    {
      tick: 128, time_seconds: 2, event_kind: "notify",
      actor_entity_index: 42, player_entity_index: null, victim_entity_index: 8,
      ability_id: 3, ability_name: null, status_impact: 1,
    },
  ];
  assert.deepEqual(abilityEventsVisibleAtTime(events, 0.99), []);
  assert.equal(abilityEventsVisibleAtTime(events, 1.1)[0].ability_name, "Dash");
  assert.equal(abilityEventsVisibleAtTime(events, 2.1)[0].event_kind, "notify");
  assert.deepEqual(abilityEventsVisibleAtTime(events, 2.91), []);
});

test("player perspective camera angles interpolate smoothly, including yaw wraparound", async () => {
  const { interpolatePlayerPerspective } = await import("../src/player-perspective.js");
  const snapshots = [
    {
      time_seconds: 0,
      players: [{
        slot: 2, x: 0, y: 0, z: 10,
        camera_pitch: 30, camera_yaw: 170, camera_roll: 0,
        camera_height: 64, is_stale: false,
      }],
    },
    {
      time_seconds: 1,
      players: [{
        slot: 2, x: 100, y: 0, z: 10,
        camera_pitch: 50, camera_yaw: -170, camera_roll: 0,
        camera_height: 80, is_stale: false,
      }],
    },
  ];
  const sample = interpolatePlayerPerspective(snapshots, 0.5, 2);
  assert.equal(sample.x, 50);
  assert.equal(sample.camera_pitch, 40);
  assert.equal(sample.camera_yaw, -180);
  assert.equal(sample.camera_height, 72);
  assert.equal(interpolatePlayerPerspective(snapshots, 0.5, 8), null);
});

test("perspective projection places forward points at the horizon centre and rejects points behind", async () => {
  const { projectPerspectivePoint } = await import("../src/player-perspective.js");
  const camera = {
    x: 0, y: 0, z: 64,
    camera_pitch: 0, camera_yaw: 0,
  };
  const viewport = { width: 400, height: 240 };
  const forward = projectPerspectivePoint(camera, { x: 1000, y: 0, z: 64 }, viewport);
  assert.ok(forward);
  assert.ok(Math.abs(forward.x - 200) < 1e-9);
  assert.ok(Math.abs(forward.y - 124.8) < 1e-9);
  assert.equal(projectPerspectivePoint(camera, { x: -100, y: 0, z: 64 }, viewport), null);
});

test("pitch-aware perspective projection centres a point along the downward view ray", async () => {
  const { projectPerspectivePoint } = await import("../src/player-perspective.js");
  const pitch = 50;
  const radians = pitch * Math.PI / 180;
  const distance = 1000;
  const camera = {
    x: 0, y: 0, z: 100,
    camera_pitch: pitch, camera_yaw: 0,
  };
  const point = {
    x: Math.cos(radians) * distance,
    y: 0,
    z: 100 - Math.sin(radians) * distance,
  };
  const projected = projectPerspectivePoint(camera, point, { width: 500, height: 300 });
  assert.ok(projected);
  assert.ok(Math.abs(projected.x - 250) < 1e-8);
  assert.ok(Math.abs(projected.y - 156) < 1e-8);
});
