import test from "node:test";
import assert from "node:assert/strict";
import { buildMapEndpointUrl, getTrustedMapImageUrl, isCurrentMapLoad } from "../src/map-assets.js";

test("only HTTPS images from the Deadlock asset CDN are trusted", () => {
  const valid = "https://assets-bucket.deadlock-api.com/assets-api-res/images/maps/minimap.png";
  assert.equal(getTrustedMapImageUrl(valid), valid);
  for (const value of [
    undefined, "", "http://assets-bucket.deadlock-api.com/map.png",
    "https://assets-bucket.deadlock-api.com.evil.example/map.png",
    "https://evil.example/assets-bucket.deadlock-api.com/map.png",
    "https://user@assets-bucket.deadlock-api.com/map.png",
    "https://assets-bucket.deadlock-api.com:8443/map.png",
    "data:image/png;base64,AAAA",
  ]) assert.equal(getTrustedMapImageUrl(value), null);
});

test("map endpoint selects a specific asset version or the latest endpoint", () => {
  assert.equal(buildMapEndpointUrl("https://api.deadlock-api.com/v1/assets", 12345),
    "https://api.deadlock-api.com/v1/assets/map?client_version=12345");
  assert.equal(buildMapEndpointUrl("https://api.deadlock-api.com/v1/assets/", null),
    "https://api.deadlock-api.com/v1/assets/map");
  assert.throws(() => buildMapEndpointUrl("https://api.deadlock-api.com/v1/assets", 0), RangeError);
  assert.throws(() => buildMapEndpointUrl("https://api.deadlock-api.com/v1/assets", 1.5), RangeError);
});

test("stale map loads cannot update a newer replay view", () => {
  assert.equal(isCurrentMapLoad(4, 4), true);
  assert.equal(isCurrentMapLoad(3, 4), false);
  assert.equal(isCurrentMapLoad(5, 4), false);
  assert.equal(isCurrentMapLoad(NaN, 4), false);
});
