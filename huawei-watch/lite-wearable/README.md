# Lite Wearable page prototype

These are initial page-source files for the Huawei Watch Fit 4 concept, based on the UI and Wear Engine P2P API shape shown in Huawei's public Lite Wearable sample:

https://github.com/Explore-In-HMOS-Wearable/sportwatch-wear-engine-lite-wearable-to-mobile

They are **not yet a complete buildable project**. Before running them, we must copy them into a complete DevEco Lite Wearable project, download Huawei's Wear Engine Lite Wearable SDK through the official developer documentation, and configure the actual companion app package name and signing fingerprint.

The buttons send request messages only. A separate Android companion app still needs to receive the message, authenticate the user, relay approved commands to Tarvis, and send a result/status message back. No direct gate command is implemented here.

Important follow-up before enabling commands:
- Confirm the exact Tarvis API endpoint and Firebase ID-token permission checks from the current worker code.
- Make Open and Close use the same toggle command if that is still the gate controller's contract.
- Disable Partial Open when confirmed status is already open.
- Add duplicate-tap protection, request correlation, timeout handling, and explicit success/failure responses.
- Never report gate movement merely because Wear Engine accepted a message.