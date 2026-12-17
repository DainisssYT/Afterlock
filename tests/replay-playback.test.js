import test from "node:test";
import assert from "node:assert/strict";
import { advanceReplayTime, findSnapshotIndexAtOrBefore, interpolatePlayerPositions } from "../src/replay-playback.js";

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

test("player positions interpolate smoothly between denser 10 Hz samples", () => {
  const samples = Array.from({ length: 11 }, (_, index) => ({
    time_seconds: index / 10,
    players: [{ slot: 2, x: index * 10, y: index * 5 }],
  }));
  assert.deepEqual(interpolatePlayerPositions(samples, 0.05), [
    { slot: 2, x: 5, y: 2.5 },
  ]);
  assert.deepEqual(interpolatePlayerPositions(samples, 0.455), [
    { slot: 2, x: 45.5, y: 22.75 },
  ]);
  assert.deepEqual(interpolatePlayerPositions(samples, 0.95), [
    { slot: 2, x: 95, y: 47.5 },
  ]);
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

test("playback speed scales replay seconds independently of display frames", () => {
  assert.equal(advanceReplayTime(10, 0.5, 2, 100), 11);
  assert.equal(advanceReplayTime(10, 0.5, 0.5, 100), 10.25);
  assert.equal(advanceReplayTime(99.9, 0.5, 2, 100), 100);
  assert.throws(() => advanceReplayTime(0, 0.1, 0, 1), RangeError);
});
