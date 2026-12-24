import test from "node:test";
import assert from "node:assert/strict";
import { fitImageContain, getMapRenderPixelRatio, projectWorldPosition, worldToMapFraction } from "../src/map-geometry.js";

const R = 10752;
const viewport = { x: 20, y: 30, width: 400, height: 400 };

test("Deadlock world axes map to the correct minimap directions", () => {
  assert.deepEqual(worldToMapFraction(0, 0, R), { left: 0.5, top: 0.5 });
  assert.deepEqual(worldToMapFraction(R, 0, R), { left: 1, top: 0.5 });
  assert.deepEqual(worldToMapFraction(-R, 0, R), { left: 0, top: 0.5 });
  assert.deepEqual(worldToMapFraction(0, R, R), { left: 0.5, top: 0 });
  assert.deepEqual(worldToMapFraction(0, -R, R), { left: 0.5, top: 1 });
});

test("world-to-map conversion rejects invalid values", () => {
  for (const radius of [0, -1, NaN, Infinity]) assert.throws(() => worldToMapFraction(0, 0, radius), RangeError);
  assert.throws(() => worldToMapFraction(NaN, 0, R), RangeError);
  assert.throws(() => worldToMapFraction(0, Infinity, R), RangeError);
});

test("positions project into the actual fitted map viewport", () => {
  assert.deepEqual(projectWorldPosition(0, 0, R, viewport), { x: 220, y: 230 });
  assert.deepEqual(projectWorldPosition(R, R, R, viewport), { x: 420, y: 30 });
  assert.deepEqual(projectWorldPosition(-R, -R, R, viewport), { x: 20, y: 430 });
});

test("positions outside map bounds are omitted instead of edge-clamped", () => {
  assert.equal(projectWorldPosition(R + 1, 0, R, viewport), null);
  assert.equal(projectWorldPosition(0, -R - 1, R, viewport), null);
});

test("map image is aspect-fit and centred without distortion", () => {
  assert.deepEqual(fitImageContain(1000, 500, 500, 500), { x: 0, y: 125, width: 500, height: 250 });
  assert.deepEqual(fitImageContain(500, 1000, 500, 500), { x: 125, y: 0, width: 250, height: 500 });
});

test("invalid image or viewport dimensions do not produce a drawable map", () => {
  assert.equal(fitImageContain(0, 500, 500, 500), null);
  assert.equal(fitImageContain(500, 500, NaN, 500), null);
  assert.equal(fitImageContain(500, -1, 500, 500), null);
  assert.equal(projectWorldPosition(0, 0, R, null), null);
});


test("map render resolution stays within the pixel budget on large fullscreen displays", () => {
  const ratio = getMapRenderPixelRatio(3840, 2160, 1, 2, 4_000_000);
  assert.ok(ratio < 1, "large fullscreen view should render below CSS pixel resolution");
  assert.ok(3840 * 2160 * ratio * ratio <= 4_000_000 + 1);
});

test("map render resolution preserves device pixel ratio on smaller viewports", () => {
  assert.equal(getMapRenderPixelRatio(800, 600, 2, 2), 2);
  assert.equal(getMapRenderPixelRatio(1920, 1080, 1, 2), 1);
});

test("map render resolution safely falls back for invalid dimensions", () => {
  assert.equal(getMapRenderPixelRatio(0, 1080, 2), 1);
  assert.equal(getMapRenderPixelRatio(1920, 1080, 0), 1);
});
