"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DEFAULT_CONFIG,
  validCoordinate,
  normalizeConfig,
  distanceMeters,
  isInsideZone
} = require("./engine");

test("validates latitude and longitude bounds without coercing null to zero", () => {
  assert.equal(validCoordinate(null, -90, 90), null);
  assert.equal(validCoordinate("", -90, 90), null);
  assert.equal(validCoordinate("47.5", -90, 90), 47.5);
  assert.equal(validCoordinate(91, -90, 90), null);
  assert.equal(validCoordinate(181, -180, 180), null);
});

test("normalizes exactly three approach zones and keeps automation disabled until complete", () => {
  const partial = normalizeConfig({
    enabled: true,
    home: { lat: 47.5, lng: 19.0 },
    zones: [{ id: "A", lat: 47.501, lng: 19.001 }, { id: "B", lat: 47.502, lng: 19.002 }]
  });
  assert.equal(partial.enabled, false);
  assert.deepEqual(partial.zones.map((zone) => zone.id), ["A", "B", "C"]);

  const complete = normalizeConfig({
    enabled: true,
    home: { lat: 47.5, lng: 19.0, radiusM: 180 },
    zones: [
      { id: "A", lat: 47.501, lng: 19.001, radiusM: 180 },
      { id: "B", lat: 47.502, lng: 19.002, radiusM: 220 },
      { id: "C", lat: 47.503, lng: 19.003, radiusM: 250 }
    ]
  });
  assert.equal(complete.enabled, true);
  assert.equal(complete.zones.length, 3);
  assert.equal(complete.zones[1].radiusM, 220);
});

test("distance calculation returns a realistic short-distance result", () => {
  const distance = distanceMeters({ lat: 0, lng: 0 }, { lat: 0, lng: 0.001 });
  assert.ok(distance > 110 && distance < 112);
});

test("approach-zone evaluation accounts for bounded GPS accuracy", () => {
  const zone = { lat: 0, lng: 0, radiusM: 100 };
  assert.equal(isInsideZone({ lat: 0, lng: 0.00099 }, zone, 10), true);
  assert.equal(isInsideZone({ lat: 0, lng: 0.00108 }, zone, 10), false);
  assert.equal(isInsideZone({ lat: 0, lng: 0.00099 }, zone, 80), false);
});

test("default config remains disabled and has three editable approach zones", () => {
  assert.equal(DEFAULT_CONFIG.enabled, false);
  assert.equal(DEFAULT_CONFIG.zones.length, 3);
});
