# Phase 10C — ESP32 Firmware Integration Plan

> **Policy:** Existing firmware (`firmware/WashroomSafety_ESP32/WashroomSafety_ESP32.ino`) was audited read-only and **not** modified or flashed.

## Observed Gaps in Current Firmware (`WashroomSafety_ESP32.ino`)
1. **TLS Verification Disabled:** Line 321 calls `client.setInsecure()`, skipping root CA verification.
2. **Legacy Direct Table POSTs:** `httpWorkerTask` (lines 329–357) posts to `/rest/v1/telemetry` and `/rest/v1/emergency_events` using `SUPABASE_ANON_KEY`, which Phase 2A RLS policies reject.
3. **Volatile RAM Queue Only:** `httpJobQueue` drops `HTTP_JOB_EMERGENCY` when `WiFi.status() != WL_CONNECTED` (line 325) instead of persisting to NVS `Preferences`.
4. **No NTP Wall-Clock Sync:** Uses monotonic `millis()` without `configTime()` UTC timestamps.
5. **Existing Strengths:** `esp_task_wdt` watchdog (lines 130–144) and `Preferences` (`"wsg01"`) for Wi-Fi/device token storage are already present.

## Separate Firmware Implementation Plan (For Future Firmware Release)
1. Embed Supabase/Cloudflare root CA bundle in `WiFiClientSecure::setCACert(...)` and remove `setInsecure()`.
2. Route emergency POSTs to `/functions/v1/device-emergency-ingress` with per-device secret header and UUID/monotonic+boot-count `external_event_id`.
3. Add NVS ring buffer (`Preferences` / LittleFS) for offline emergency persistence & retry backoff across Wi-Fi outages and reboots.
4. Add SNTP `configTime()` synchronization and `protoVer` / `esp_reset_reason()` fields in `GET_STATUS`.
