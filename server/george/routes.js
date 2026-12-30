"use strict";

const {
  DEFAULT_CONFIG: GEORGE_DEFAULT_CONFIG,
  validCoordinate: georgeValidCoordinate,
  normalizeConfig: georgeNormalizeConfig,
  distanceMeters: georgeDistanceMeters,
  isInsideZone: georgeIsInsideZone
} = require("./engine");

/**
 * George arrival automation routes.
 * This module is deliberately isolated from Tarvis UI and device adapters so it
 * can be packaged as a reusable arrival-automation product or agent skill later.
 */
function registerGeorgeRoutes(app, { db, requireAuth, requirePermission, requireOwner, gateAdapter }) {
const tenantId = String(process.env.GEORGE_TENANT_ID || "default");
if (!/^[A-Za-z0-9_-]{1,64}$/.test(tenantId)) throw new Error("GEORGE_TENANT_ID must be 1-64 safe characters.");
const tenantRef = db.collection("georgeTenants").doc(tenantId);
const configRef = tenantRef.collection("config").doc("current");
const devicesCollection = tenantRef.collection("devices");
const eventsCollection = tenantRef.collection("events");
const stateRef = tenantRef.collection("state").doc("arrival");
if (!gateAdapter) throw new Error("George requires a host gate actuator adapter.");
/* ===== GEORGE ARRIVAL AUTOMATION ===== */

function georgeDeviceRef(uid, deviceId) {
  return devicesCollection.doc(uid + "_" + deviceId);
}

app.get("/george/config", requireAuth, requirePermission("gate"), async (req, res) => {
  try {
    const snapshot = await configRef.get();
    res.json({ config: snapshot.exists ? georgeNormalizeConfig(snapshot.data()) : GEORGE_DEFAULT_CONFIG });
  } catch (error) {
    console.error("[GEORGE CONFIG GET]", error);
    res.status(500).json({ error: "Could not load George configuration." });
  }
});

app.get("/george/device/config", requireAuth, requirePermission("gate"), async (req, res) => {
  try {
    const snapshot = await configRef.get();
    res.json({ config: snapshot.exists ? georgeNormalizeConfig(snapshot.data()) : GEORGE_DEFAULT_CONFIG });
  } catch (error) {
    console.error("[GEORGE DEVICE CONFIG GET]", error);
    res.status(500).json({ error: "Could not load George configuration." });
  }
});

app.put("/george/config", requireAuth, requireOwner, async (req, res) => {
  try {
    const config = georgeNormalizeConfig(req.body);
    if (req.body?.enabled === true && !config.enabled) {
      return res.status(400).json({ error: "Set the home marker and all three approach pins before enabling George." });
    }
    await configRef.set({
      ...config,
      updatedAt: require("firebase-admin/firestore").FieldValue.serverTimestamp(),
      updatedBy: req.user.uid
    }, { merge: false });
    res.json({ success: true, config });
  } catch (error) {
    console.error("[GEORGE CONFIG SAVE]", error);
    res.status(500).json({ error: "Could not save George configuration." });
  }
});

app.get("/george/devices", requireAuth, requireOwner, async (req, res) => {
  try {
    const snapshot = await devicesCollection.limit(100).get();
    const devices = snapshot.docs.map((doc) => {
      const data = doc.data() || {};
      return {
        deviceId: data.deviceId || "",
        deviceName: data.deviceName || "Android device",
        uid: data.uid || "",
        enabled: data.enabled === true,
        monitoringEnabled: data.monitoringEnabled !== false,
        armed: data.armed === true,
        registeredAt: data.registeredAt?.toDate?.()?.toISOString?.() || null,
        lastSeenAt: data.lastSeenAt?.toDate?.()?.toISOString?.() || null,
        lastDepartureAt: data.lastDepartureAt?.toDate?.()?.toISOString?.() || null
      };
    });
    res.json({ devices });
  } catch (error) {
    console.error("[GEORGE DEVICES]", error);
    res.status(500).json({ error: "Could not load George devices." });
  }
});

app.post("/george/devices/register", requireAuth, requirePermission("gate"), async (req, res) => {
  try {
    const deviceId = String(req.body?.deviceId || "").trim();
    const deviceName = String(req.body?.deviceName || "Android device").trim().slice(0, 80);
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(deviceId)) {
      return res.status(400).json({ error: "A valid device identifier is required." });
    }
    const ref = georgeDeviceRef(req.user.uid, deviceId);
    const existing = await ref.get();
    if (existing.exists && existing.data()?.enabled === false) {
      return res.status(403).json({ error: "This phone was disabled by the George owner." });
    }
    await ref.set({
      uid: req.user.uid,
      deviceId,
      deviceName: deviceName || "Android device",
      platform: "android",
      enabled: true,
      monitoringEnabled: true,
      armed: existing.exists ? existing.data()?.armed === true : false,
      registeredAt: existing.exists
        ? existing.data()?.registeredAt || require("firebase-admin/firestore").FieldValue.serverTimestamp()
        : require("firebase-admin/firestore").FieldValue.serverTimestamp(),
      lastSeenAt: require("firebase-admin/firestore").FieldValue.serverTimestamp()
    }, { merge: true });
    res.json({ success: true, deviceId, enabled: true });
  } catch (error) {
    console.error("[GEORGE DEVICE REGISTER]", error);
    res.status(500).json({ error: "Could not register this device." });
  }
});


app.post("/george/devices/:deviceId/disable-self", requireAuth, requirePermission("gate"), async (req, res) => {
  try {
    const deviceId = String(req.params.deviceId || "");
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(deviceId)) return res.status(400).json({ error: "Invalid device identifier." });
    const ref = georgeDeviceRef(req.user.uid, deviceId);
    const snapshot = await ref.get();
    if (!snapshot.exists) return res.status(404).json({ error: "Device not found." });
    await ref.set({
      monitoringEnabled: false,
      armed: false,
      monitoringDisabledAt: require("firebase-admin/firestore").FieldValue.serverTimestamp()
    }, { merge: true });
    res.json({ success: true, monitoringEnabled: false });
  } catch (error) {
    console.error("[GEORGE DEVICE PAUSE]", error);
    res.status(500).json({ error: "Could not pause George on this phone." });
  }
});

app.get("/george/devices/:deviceId/status", requireAuth, requirePermission("gate"), async (req, res) => {
  try {
    const deviceId = String(req.params.deviceId || "");
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(deviceId)) return res.status(400).json({ error: "Invalid device identifier." });
    const snapshot = await georgeDeviceRef(req.user.uid, deviceId).get();
    if (!snapshot.exists) return res.status(404).json({ error: "Device not found." });
    const data = snapshot.data() || {};
    res.json({ enabled: data.enabled === true, monitoringEnabled: data.monitoringEnabled !== false, armed: data.armed === true });
  } catch (error) {
    console.error("[GEORGE DEVICE STATUS]", error);
    res.status(500).json({ error: "Could not read George device status." });
  }
});

app.post("/george/devices/:deviceId/disable", requireAuth, requireOwner, async (req, res) => {
  try {
    const deviceId = String(req.params.deviceId || "");
    const snapshot = await devicesCollection.where("deviceId", "==", deviceId).get();
    if (snapshot.empty) return res.status(404).json({ error: "Device not found." });
    const batch = db.batch();
    snapshot.docs.forEach((doc) => batch.set(doc.ref, { enabled: false, monitoringEnabled: false, armed: false, disabledAt: require("firebase-admin/firestore").FieldValue.serverTimestamp() }, { merge: true }));
    await batch.commit();
    res.json({ success: true });
  } catch (error) {
    console.error("[GEORGE DEVICE DISABLE]", error);
    res.status(500).json({ error: "Could not disable this device." });
  }
});

app.post("/george/devices/:deviceId/enable", requireAuth, requireOwner, async (req, res) => {
  try {
    const deviceId = String(req.params.deviceId || "");
    const snapshot = await devicesCollection.where("deviceId", "==", deviceId).get();
    if (snapshot.empty) return res.status(404).json({ error: "Device not found." });
    const batch = db.batch();
    snapshot.docs.forEach((doc) => batch.set(doc.ref, {
      enabled: true,
      monitoringEnabled: false,
      armed: false,
      enabledAt: require("firebase-admin/firestore").FieldValue.serverTimestamp()
    }, { merge: true }));
    await batch.commit();
    res.json({ success: true, monitoringEnabled: false });
  } catch (error) {
    console.error("[GEORGE DEVICE ENABLE]", error);
    res.status(500).json({ error: "Could not re-enable this phone." });
  }
});

app.post("/george/events/home", requireAuth, requirePermission("gate"), async (req, res) => {
  try {
    const deviceId = String(req.body?.deviceId || "");
    const lat = georgeValidCoordinate(req.body?.lat, -90, 90);
    const lng = georgeValidCoordinate(req.body?.lng, -180, 180);
    const accuracy = Number(req.body?.accuracy);
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(deviceId) || lat === null || lng === null ||
        !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100) {
      return res.status(400).json({ error: "Invalid home location." });
    }
    const [configSnapshot, deviceSnapshot] = await Promise.all([
      configRef.get(),
      georgeDeviceRef(req.user.uid, deviceId).get()
    ]);
    const config = configSnapshot.exists ? georgeNormalizeConfig(configSnapshot.data()) : GEORGE_DEFAULT_CONFIG;
    if (config.home.lat === null || config.home.lng === null) {
      return res.status(409).json({ error: "George home location is not configured." });
    }
    if (!deviceSnapshot.exists || deviceSnapshot.data()?.enabled !== true || deviceSnapshot.data()?.monitoringEnabled === false) {
      return res.status(403).json({ error: "This phone is not registered with George." });
    }
    if (georgeDistanceMeters({ lat, lng }, config.home) > config.home.radiusM + Math.min(accuracy, 20)) {
      return res.status(422).json({ error: "Phone is outside the home boundary." });
    }
    await deviceSnapshot.ref.set({
      armed: false,
      lastHomeAt: require("firebase-admin/firestore").FieldValue.serverTimestamp(),
      lastSeenAt: require("firebase-admin/firestore").FieldValue.serverTimestamp()
    }, { merge: true });
    res.json({ success: true, armed: false });
  } catch (error) {
    console.error("[GEORGE HOME]", error);
    res.status(500).json({ error: "Could not reset George at home." });
  }
});

app.post("/george/events/departed", requireAuth, requirePermission("gate"), async (req, res) => {
  try {
    const deviceId = String(req.body?.deviceId || "");
    const lat = georgeValidCoordinate(req.body?.lat, -90, 90);
    const lng = georgeValidCoordinate(req.body?.lng, -180, 180);
    const accuracy = Number(req.body?.accuracy);
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(deviceId) || lat === null || lng === null ||
        !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100) {
      return res.status(400).json({ error: "Invalid departure location." });
    }

    const [configSnapshot, deviceSnapshot] = await Promise.all([
      configRef.get(),
      georgeDeviceRef(req.user.uid, deviceId).get()
    ]);
    const config = configSnapshot.exists ? georgeNormalizeConfig(configSnapshot.data()) : GEORGE_DEFAULT_CONFIG;
    if (!config.enabled) return res.status(409).json({ error: "George is not enabled." });
    if (!deviceSnapshot.exists || deviceSnapshot.data()?.enabled !== true || deviceSnapshot.data()?.monitoringEnabled === false) {
      return res.status(403).json({ error: "This phone is not registered with George." });
    }

    const distance = georgeDistanceMeters({ lat, lng }, config.home);
    if (distance <= config.home.radiusM) {
      return res.status(409).json({ error: "Phone is still inside the home zone.", armed: false });
    }

    await deviceSnapshot.ref.set({
      armed: true,
      lastDepartureAt: require("firebase-admin/firestore").FieldValue.serverTimestamp(),
      lastSeenAt: require("firebase-admin/firestore").FieldValue.serverTimestamp()
    }, { merge: true });
    res.json({ success: true, armed: true });
  } catch (error) {
    console.error("[GEORGE DEPARTURE]", error);
    res.status(500).json({ error: "Could not arm George for this phone." });
  }
});

app.post("/george/events/arrived", requireAuth, requirePermission("gate"), async (req, res) => {
  try {
    const deviceId = String(req.body?.deviceId || "");
    const eventId = String(req.body?.eventId || "");
    const zoneId = String(req.body?.zoneId || "").toUpperCase();
    const lat = georgeValidCoordinate(req.body?.lat, -90, 90);
    const lng = georgeValidCoordinate(req.body?.lng, -180, 180);
    const accuracy = Number(req.body?.accuracy);

    if (!/^[A-Za-z0-9_-]{8,80}$/.test(deviceId) ||
        !/^[A-Za-z0-9_-]{8,80}$/.test(eventId) ||
        !["A", "B", "C"].includes(zoneId) ||
        lat === null || lng === null ||
        !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 60) {
      return res.status(400).json({ error: "Invalid arrival event or GPS accuracy." });
    }

    const [configSnapshot, deviceSnapshot] = await Promise.all([
      configRef.get(),
      georgeDeviceRef(req.user.uid, deviceId).get()
    ]);
    const config = configSnapshot.exists ? georgeNormalizeConfig(configSnapshot.data()) : GEORGE_DEFAULT_CONFIG;
    const zone = config.zones.find((item) => item.id === zoneId);
    if (!config.enabled || !zone || !zone.enabled || zone.lat === null) {
      return res.status(409).json({ error: "George or this approach zone is disabled." });
    }
    if (!deviceSnapshot.exists || deviceSnapshot.data()?.enabled !== true || deviceSnapshot.data()?.monitoringEnabled === false) {
      return res.status(403).json({ error: "This phone is not registered with George." });
    }

    if (!georgeIsInsideZone({ lat, lng }, zone, accuracy)) {
      return res.status(422).json({ error: "Phone is outside the configured approach zone.", retryable: false });
    }

    const firestore = require("firebase-admin/firestore");
    const deviceRef = deviceSnapshot.ref;
    const eventRef = eventsCollection.doc(deviceId + "_" + eventId);
    const gateStatusRef = db.collection("gateStatus").doc("current");
    const commandRef = gateAdapter.createCommandRef();
    const now = Date.now();

    const result = await db.runTransaction(async (transaction) => {
      const [device, gate, state, previousEvent] = await Promise.all([
        transaction.get(deviceRef),
        transaction.get(gateStatusRef),
        transaction.get(stateRef),
        transaction.get(eventRef)
      ]);

      if (previousEvent.exists) return { accepted: false, reason: "duplicate_event" };
      if (!device.exists || device.data()?.uid !== req.user.uid || device.data()?.enabled !== true || device.data()?.monitoringEnabled === false) {
        return { accepted: false, reason: "device_disabled" };
      }
      if (device.data()?.armed !== true) return { accepted: false, reason: "not_armed" };

      const physicalStatus = gate.exists ? gate.data()?.status : "unknown";
      if (physicalStatus === "unknown" || !["open", "closed"].includes(physicalStatus)) {
        return { accepted: false, reason: "gate_status_unknown", retryable: true };
      }

      const lastCommandId = state.exists ? state.data()?.lastCommandId : null;
      if (physicalStatus === "closed" && lastCommandId) {
        const lastCommandSnapshot = await transaction.get(db.collection("commands").doc(lastCommandId));
        const lastCommandStatus = lastCommandSnapshot.exists ? lastCommandSnapshot.data()?.status : null;
        if (["pending", "processing"].includes(lastCommandStatus)) {
          transaction.set(deviceRef, {
            armed: false,
            lastSeenAt: firestore.FieldValue.serverTimestamp()
          }, { merge: true });
          transaction.create(eventRef, {
            uid: req.user.uid, deviceId, zoneId, outcome: "coalesced_pending_command",
            createdAt: firestore.FieldValue.serverTimestamp()
          });
          return { accepted: true, opened: false, reason: "coalesced_pending_command" };
        }
      }

      if (physicalStatus === "open") {
        transaction.set(deviceRef, {
          armed: false,
          lastSeenAt: firestore.FieldValue.serverTimestamp()
        }, { merge: true });
        transaction.create(eventRef, {
          uid: req.user.uid, deviceId, zoneId, outcome: "gate_already_open",
          createdAt: firestore.FieldValue.serverTimestamp()
        });
        return { accepted: true, opened: false, reason: "gate_already_open" };
      }

      const cooldownUntil = state.exists ? state.data()?.cooldownUntil?.toDate?.()?.getTime?.() || 0 : 0;
      if (cooldownUntil > now) {
        transaction.set(deviceRef, {
          armed: false,
          lastSeenAt: firestore.FieldValue.serverTimestamp()
        }, { merge: true });
        transaction.create(eventRef, {
          uid: req.user.uid, deviceId, zoneId, outcome: "coalesced",
          createdAt: firestore.FieldValue.serverTimestamp()
        });
        return { accepted: true, opened: false, reason: "coalesced" };
      }

      gateAdapter.queueOpen(transaction, commandRef, {
        uid: req.user.uid,
        deviceId,
        zoneId,
        eventId,
        serverTimestamp: firestore.FieldValue.serverTimestamp()
      });
      transaction.set(stateRef, {
        lastCommandAt: firestore.FieldValue.serverTimestamp(),
        lastCommandId: commandRef.id,
        cooldownUntil: firestore.Timestamp.fromDate(new Date(now + 60000))
      }, { merge: true });
      transaction.set(deviceRef, {
        armed: false,
        lastArrivalAt: firestore.FieldValue.serverTimestamp(),
        lastArrivalZone: zoneId,
        lastSeenAt: firestore.FieldValue.serverTimestamp()
      }, { merge: true });
      transaction.create(eventRef, {
        uid: req.user.uid, deviceId, zoneId, outcome: "command_queued",
        commandId: commandRef.id,
        createdAt: firestore.FieldValue.serverTimestamp()
      });
      return { accepted: true, opened: true, commandId: commandRef.id, reason: "command_queued" };
    });

    res.json({ success: true, ...result });
  } catch (error) {
    console.error("[GEORGE ARRIVAL]", error);
    res.status(500).json({ error: "Could not process George arrival event." });
  }
});

app.get("/george/events", requireAuth, requireOwner, async (req, res) => {
  try {
    const snapshot = await eventsCollection.orderBy("createdAt", "desc").limit(30).get();
    res.json({
      events: snapshot.docs.map((doc) => {
        const data = doc.data() || {};
        return {
          deviceId: data.deviceId || "",
          zoneId: data.zoneId || "",
          outcome: data.outcome || "",
          createdAt: data.createdAt?.toDate?.()?.toISOString?.() || null
        };
      })
    });
  } catch (error) {
    console.error("[GEORGE EVENTS]", error);
    res.status(500).json({ error: "Could not load George event history." });
  }
});
}

module.exports = { registerGeorgeRoutes };
