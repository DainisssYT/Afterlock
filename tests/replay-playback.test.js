import test from "node:test";
import assert from "node:assert/strict";
import { findSnapshotIndexAtOrBefore } from "../src/replay-playback.js";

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
