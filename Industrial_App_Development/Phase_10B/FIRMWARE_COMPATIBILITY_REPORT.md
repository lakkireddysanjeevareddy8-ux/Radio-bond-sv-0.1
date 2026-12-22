# Phase 10B — Firmware Compatibility & Protocol Audit

> **Policy:** Existing ESP32 firmware was **not** modified or flashed.

## Verified Firmware Capabilities vs Future Firmware Requirements
| Capability | Current WSG-01 Firmware | Required Firmware Enhancement for Full Commercial Autonomy |
|---|---|---|
| **BLE GATT & Emergency Events** | Supported (`4fafc201-...`, `26a8`/`26a9`/`26aa`, 32-byte pairing token) | Add protocol version field (`protoVer`) and monotonic sequence counter (`seq`) in all payloads |
| **Offline Autonomous Alarm** | Local buzzer/radar operate without Wi-Fi/internet | Add non-volatile ring buffer (NVS/LittleFS) to persist undelivered emergency events across ESP32 reboots |
| **Cloud HTTPS Ingress** | Provisioned Wi-Fi works; cloud endpoint not active in firmware | POST authenticated JSON to `/functions/v1/device-emergency-ingress` with TLS cert pinning, `external_event_id`, and retry backoff |
| **Watchdog & Reset Reason** | Basic uptime/heartbeat | Include `esp_reset_reason()` and `free_heap` in `GET_STATUS` / heartbeat payloads |
