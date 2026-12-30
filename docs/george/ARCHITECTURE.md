# George — product architecture

George is a reusable, tenant-scoped arrival automation engine. Tarvis is its first host application, not a hard dependency of the core domain.

## Product boundaries

- server/george/routes.js: server-side domain and API module, tenant-scoped through GEORGE_TENANT_ID.
- server/george/tarvisGateAdapter.js: HAL command-queue adapter; alternate hosts can provide their own actuator adapter.
- public/george.*: Tarvis administration UI and map editor; not part of the engine.
- TarvisPhone: Android location adapter. Other clients can implement the same event contract.
- HAL/Shelly: one host-specific actuator adapter, invoked through Tarvis's existing Firestore command queue.

## Data model

- georgeTenants/{tenantId}/config/current: home boundary, exactly three configurable approach zones, global enable switch and schema version.
- georgeTenants/{tenantId}/devices/{uid}_{deviceId}: registered device ownership, enabled/armed state and timestamps. No continuous location history is stored.
- georgeTenants/{tenantId}/state/arrival: central command cooldown and last command ID. The transaction is the cross-device deduplication boundary.
- georgeTenants/{tenantId}/events/{deviceId}_{eventId}: minimal audit outcome (zone, device, outcome and timestamp); no raw coordinates.

## Event contract

1. An authenticated, gate-authorised phone registers a stable random device ID.
2. On confirmed exit from the home boundary, the phone posts POST /george/events/departed.
3. The Android adapter uses a visible foreground location service: balanced-power fixes every ~12 seconds while far away, then high-accuracy fixes about every 2.5 seconds within 3.5 km of home or an approach pin. On entering a configured approach zone, it posts POST /george/events/arrived with a fresh event ID, zone ID and a one-time location fix.
4. The backend verifies device ownership, enablement, armed state, GPS accuracy and point-in-zone distance.
5. A Firestore transaction reads device state, physical gate state and the shared cooldown. It creates at most one commands document (action: gate) for the arrival window.
6. If the gate is already open, its state is unknown, the device is not armed, or the event is duplicated, no open command is queued.

## Security and safety invariants

- Only an owner can edit global map configuration or disable devices.
- A phone can only submit events for its own registered device.
- The backend, not the phone or an AI agent, decides whether an arrival event may create a gate command.
- The gate is never toggled when its physical state is unknown or already open.
- No raw GPS coordinates are persisted in the event log.
- Automatic opening is opt-in and remains disabled until all four map points are configured.
- The shared 60-second cooldown coalesces near-simultaneous arrivals from multiple phones.

## Future agent skill contract

An agentic interface may expose read/configuration tools such as george.get_status, george.list_devices, george.list_zones, george.set_zone and george.set_enabled. These tools should be tenant-scoped and permission-checked.

A future george.request_test tool should only simulate evaluation and return the decision; it must not actuate the gate. There should be no unrestricted natural-language open_gate tool in the George skill. Real arrival actuation remains a deterministic backend decision using authenticated device events and the physical gate state.

## Packaging direction

Keep the domain API and data schema versioned, document the device event contract, and isolate host-specific actuators behind an adapter interface before offering George outside Tarvis. The current Tarvis integration is the first reference adapter, not yet a standalone commercial release. The Tarvis actuator adapter currently writes to the existing top-level commands collection, so the safe deployment boundary is one HAL installation per Firebase project. Before a shared-project multi-tenant SaaS release, implement a tenant-aware command queue and matching device firmware adapter; a distinct GEORGE_TENANT_ID alone does not isolate physical actuators.

## Commercial hardening before external release

- Replace the prototype OpenStreetMap public tile endpoint with a configurable commercial tile provider or a properly operated tile service; do not assume public tiles are an unlimited production API.
- Add Android Play Integrity/device attestation and event freshness checks before treating device events as a strong access-control signal. GPS coordinates can be spoofed on compromised or developer-configured phones.
- Add tenant onboarding, billing/licensing, actuator adapters and explicit per-tenant retention policies.
- Validate the actuator's reported gate state and command completion on real hardware. A queued command is not proof that the physical gate opened.
- Add integration tests against the Firestore emulator for simultaneous phone arrivals, stale gate state, pending commands and device revocation.


The location intervals are targets, not hard real-time guarantees. GPS reception, Android power management, network connectivity and the ESP32's Firestore polling interval affect end-to-end timing. The persistent foreground notification is intentional; the service trades some battery for predictable arrival detection and should be measured on the actual phones before production use.
