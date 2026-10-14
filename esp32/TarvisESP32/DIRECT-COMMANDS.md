# Tarvis HAL direct gate commands

This change adds an authenticated HTTP command endpoint to the ESP32 and lets Berry use it instead of waiting for a Firestore polling cycle. The website continues to call Berry's authenticated API; the browser does not call the ESP32 directly.

## Configure the ESP32 token (keep it secret)

1. Open your local, ignored file `esp32/TarvisESP32/secrets.h`.
2. Add this definition using a long random value of your own:

```cpp
#define HAL_COMMAND_TOKEN "PASTE_A_LONG_RANDOM_TOKEN_HERE"
```

3. Do not commit or share `secrets.h`. The sketch intentionally fails to compile until this token is defined.
4. Upload the sketch. It exposes `POST http://192.168.100.184/command` on your local network. The request body must be plain text `gate` or `partial`, with the matching `X-Tarvis-Token` header.

## Configure Berry

On the Raspberry Pi, create a systemd override for the existing service:

```bash
sudo systemctl edit tarvis.service
``

Add the following, replacing the token with the exact same value used in `secrets.h`:

```ini
[Service]
Environment="HAL_COMMAND_URL=http://192.168.100.184/command"
Environment="HAL_COMMAND_TOKEN=PASTE_THE_SAME_RANDOM_TOKEN_HERE"
```

Then apply it:

```bash
sudo systemctl daemon-reload
sudo systemctl restart tarvis.service
sudo systemctl status tarvis.service --no-pager
```

When both variables are configured, Berry sends gate commands directly to HAL. If neither variable is configured, Berry retains the Firestore queue for backward compatibility with the current ESP32 firmware. If only one variable is configured, Berry fails safely instead of silently queueing a command.

## Important migration order

1. Merge/pull the code and upload the ESP32 sketch with the token configured.
2. Configure the Berry systemd override only after the new sketch is running and reachable.
3. Test Open, Close, and Partial Open while watching the ESP32 serial output and Berry logs.
4. Keep the legacy Firestore poller enabled during this first test. Once direct delivery is confirmed, the polling code can be removed in a follow-up change.

The HTTP endpoint should remain accessible only on your trusted home LAN. Do not forward port 80 from the internet to the ESP32. Berry's existing Firebase authentication and gate permission remain in front of the public-facing gate API.
