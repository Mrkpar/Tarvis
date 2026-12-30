"use strict";

const DEFAULT_CONFIG = Object.freeze({
  schemaVersion: 1,
  enabled: false,
  home: Object.freeze({ lat: null, lng: null, radiusM: 180 }),
  zones: Object.freeze([
    Object.freeze({ id: "A", name: "Approach A", enabled: true, lat: null, lng: null, radiusM: 180 }),
    Object.freeze({ id: "B", name: "Approach B", enabled: true, lat: null, lng: null, radiusM: 180 }),
    Object.freeze({ id: "C", name: "Approach C", enabled: true, lat: null, lng: null, radiusM: 180 })
  ])
});

function validCoordinate(value, min, max) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max ? number : null;
}

function normalizePoint(point, fallbackRadius) {
  const source = point && typeof point === "object" ? point : {};
  const lat = source.lat == null ? null : validCoordinate(source.lat, -90, 90);
  const lng = source.lng == null ? null : validCoordinate(source.lng, -180, 180);
  const radius = Number(source.radiusM);
  return {
    lat: lat !== null && lng !== null ? lat : null,
    lng: lat !== null && lng !== null ? lng : null,
    radiusM: Number.isFinite(radius) ? Math.min(1000, Math.max(30, Math.round(radius))) : fallbackRadius
  };
}

function normalizeConfig(input) {
  const source = input && typeof input === "object" ? input : {};
  const home = normalizePoint(source.home, DEFAULT_CONFIG.home.radiusM);
  const incomingZones = Array.isArray(source.zones) ? source.zones : [];
  const zones = ["A", "B", "C"].map((id) => {
    const found = incomingZones.find((zone) => zone && zone.id === id) || {};
    return {
      id,
      name: "Approach " + id,
      enabled: found.enabled !== false,
      ...normalizePoint(found, 180)
    };
  });
  const complete = home.lat !== null && zones.every((zone) => zone.lat !== null && zone.enabled);
  return {
    schemaVersion: 1,
    enabled: source.enabled === true && complete,
    home,
    zones
  };
}

function distanceMeters(a, b) {
  const radians = (value) => value * Math.PI / 180;
  const earthRadius = 6371000;
  const dLat = radians(b.lat - a.lat);
  const dLng = radians(b.lng - a.lng);
  const lat1 = radians(a.lat);
  const lat2 = radians(b.lat);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * earthRadius * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function isInsideZone(point, zone, accuracy = 0) {
  if (!point || !zone || zone.lat == null || zone.lng == null) return false;
  if (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > 60) return false;
  return distanceMeters(point, zone) <= zone.radiusM + Math.min(accuracy, 15);
}

module.exports = {
  DEFAULT_CONFIG,
  validCoordinate,
  normalizePoint,
  normalizeConfig,
  distanceMeters,
  isInsideZone
};
