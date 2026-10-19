# Tarvis for Huawei Watch Fit 4

This folder is a separate prototype for a native Huawei Lite Wearable app. It does not modify the existing Wear OS app or the Tarvis web app.

## Goal

Provide three on-watch actions:

- Open
- Close
- Partial Open

The watch app must send a command to a companion app on the paired Android phone using Huawei Wear Engine. The phone companion will relay an authenticated request to Tarvis on Berry. The prototype must not issue gate commands until the message path, authentication, and command acknowledgement have been tested.

## Device and development model

The Huawei Watch Fit 4 is a Huawei **Lite Wearable**, not a Wear OS device. The existing `com.tarvis.watch` Android Wear OS APK is not the package we can install on it.

Use **DevEco Studio on the user's Windows laptop or desktop** to develop and build the Huawei wearable package. Do not use the Shadow host for development, signing, builds, or deployment.

Huawei's Lite Wearable examples use a native wearable project plus a companion Android app and Huawei Wear Engine. The community sample explicitly lists the Watch Fit 3/4 as supported and describes building/running the wearable app with DevEco Studio:
- https://github.com/Explore-In-HMOS-Wearable/sportwatch-wear-engine-lite-wearable-to-mobile
- https://developer.huawei.com/consumer/en/codelab/WearEngine/index.html
- https://developer.huawei.com/consumer/en/multidevice/wearables/get-started/

## Planned architecture

```text
Huawei Watch Fit 4
  Native Lite Wearable app (three buttons)
       | Huawei Wear Engine P2P message
       v
Samsung Galaxy A53
  Android companion app + Huawei Health/Wear Engine
       | HTTPS + Firebase ID token
       v
Tarvis worker on Berry (Raspberry Pi)
  Authenticated gate command endpoint
       |
       v
Existing gate controller
```

The phone is the bridge between the watch and Tarvis. The watch must not store a long-lived Tarvis bearer token. The phone app must require the user to be signed in and use the existing Tarvis authentication/authorization model; no unauthenticated public gate endpoint will be added for this prototype.

## How we will install it on the physical watch

1. Install **DevEco Studio** on the user's Windows laptop/desktop. This is a local development tool; no Shadow setup is needed.
2. Install/confirm the Huawei phone-side requirements on the Samsung A53: Huawei Health, and Huawei's Lite Wearable app-debugging helper if Huawei's current workflow requires it.
3. Sign in to a Huawei developer account and configure the project signing/debug profile as required by the current DevEco workflow.
4. Connect the watch to Huawei Health and enable any supported developer/debug mode required by the Fit 4 firmware.
5. Use DevEco Studio's Lite Wearable run/debug workflow and Huawei's phone-side helper to install the signed wearable package. This is not the same as installing an Android APK with ADB.
6. If direct local debug installation is blocked on this Fit 4 firmware/account/region, package the app for AppGallery Connect review/distribution instead. We will test this gate early before investing in the full feature set.

Huawei's documentation says Lite Wearable debugging relies on the Huawei Health app and an app-debugging assistant on the phone. Exact menu names and eligibility can vary by DevEco version, device firmware, and region, so we must verify on the actual watch rather than assume ordinary Android sideloading works.

## Implementation milestones

1. **Installability spike:** a minimal native wearable app can be installed and launched on the actual Watch Fit 4.
2. **Wear Engine spike:** the phone and watch exchange a harmless `PING` / `PONG` message.
3. **Phone-to-Tarvis bridge:** the Android app signs in, obtains a Firebase ID token, and can query gate status through the existing authenticated Tarvis API.
4. **Read-only watch status:** display the current gate status on the watch.
5. **Commands:** wire Open, Close, and Partial Open only after confirming the actual endpoint contract and adding safe error/acknowledgement handling. Open and Close must use the same toggle command if that remains the current gate-controller behavior; Partial Open remains distinct and must be disabled when the gate is already open.

## Security and reliability requirements

- No gate command from a button's optimistic UI state alone; show success only after a confirmed phone/Tarvis response.
- Handle disconnected watch, disconnected phone, expired sign-in, and failed Tarvis requests.
- Avoid duplicate commands from double taps or Wear Engine retries.
- Never commit Firebase credentials, signing keys, developer certificates, device identifiers, or Tarvis secrets.
- Keep this prototype on its own branch until it is built and tested. Do not deploy it to Firebase Hosting or merge it into `main` as part of the initial spike.

## Current status

- [x] Created isolated branch: `feat/huawei-watch-fit4-prototype`
- [x] Confirmed the official Huawei Wear Engine documentation describes phone/watch app messaging.
- [x] Found a Huawei Lite Wearable sample listing Watch Fit 3/4 support.
- [ ] Verify whether the current Watch Fit 4 firmware permits local developer installation.
- [ ] Build and install the minimal native app.
- [ ] Verify phone/watch P2P messaging.
- [ ] Implement the authenticated Tarvis bridge and gate controls.
