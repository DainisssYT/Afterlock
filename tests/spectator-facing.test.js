import test from "node:test";
import assert from "node:assert/strict";
import { annotateMapObjectFacing, interpolateMapObjects } from "../src/replay-playback.js";

const sample = (x, y, extra = {}) => ({
  entity_index: 4, entity_serial: 2, kind: "trooper",
  x, y, z: 0, is_stale: false, ...extra,
});
const timeline = (points) => points.map((object, i) => ({ time_seconds: i / 10, objects: [object] }));

test("legacy map samples retain their shape when interpolated", () => {
  const snapshots = timeline([sample(0, 0), sample(10, 0)]);
  assert.deepEqual(interpolateMapObjects(snapshots, 0.05), [sample(5, 0)]);
});

test("NPC facing persists at rest and does not cross teleports or entity reuse", () => {
  const snapshots = timeline([sample(0, 0), sample(10, 0), sample(10, 0),
    sample(5000, 0), sample(5000, 0, { entity_serial: 3 })]);
  annotateMapObjectFacing(snapshots);
  assert.equal(snapshots[1].objects[0].yaw_radians, 0);
  assert.equal(snapshots[2].objects[0].yaw_radians, 0);
  assert.equal(snapshots[3].objects[0].yaw_radians, null);
  assert.equal(snapshots[4].objects[0].yaw_radians, null);
});

test("NPC facing interpolates across the shortest angle", () => {
  const snapshots = timeline([
    sample(0, 0, { yaw_radians: Math.PI - 0.1 }),
    sample(10, 0, { yaw_radians: -Math.PI + 0.1 }),
  ]);
  const yaw = interpolateMapObjects(snapshots, 0.05)[0].yaw_radians;
  assert.ok(Math.abs(Math.abs(yaw) - Math.PI) < 1e-8);
});
