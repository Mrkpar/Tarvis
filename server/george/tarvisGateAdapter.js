"use strict";

/**
 * Tarvis/HAL actuator adapter.
 * George decides whether an arrival is valid; this adapter only translates the
 * approved decision into the existing Tarvis Firestore command contract.
 */
function createTarvisGateAdapter({ db }) {
  return {
    createCommandRef() {
      return db.collection("commands").doc();
    },
    queueOpen(transaction, commandRef, event) {
      transaction.create(commandRef, {
        action: "gate",
        intent: "open",
        status: "pending",
        createdBy: event.uid,
        source: "george",
        george: {
          deviceId: event.deviceId,
          zoneId: event.zoneId,
          eventId: event.eventId
        },
        createdAt: event.serverTimestamp
      });
    }
  };
}

module.exports = { createTarvisGateAdapter };
