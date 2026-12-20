# WSG-01 Versioned Telemetry Protocol Specification (v1 Verified vs v2 Roadmap)

**Audited Firmware (Read-Only):** `firmware/WashroomSafety_ESP32/WashroomSafety_ESP32.ino` (`v1.2.0-esp32`, `PROTOCOL_VERSION = 1`)  
**Policy:** Existing firmware was inspected read-only and was NOT modified or flashed during Phase 8.

---

## 1. Currently Verified Firmware Telemetry (`PROTOCOL_VERSION = 1`)

### Verified Heartbeat (`processBleStatusHeartbeat()`, lines 1942–1974)
Emitted every `30,000 ms` over `CHAR_STATUS_UUID` (`beb5483e-36e1-4688-b7f5-ea07361b26a9`):
- `type`: `"status"`, `status`: `"HEARTBEAT"`
- `device_state`: state string (`IDLE`, `PRESENT`, `EMERGENCY`, etc.)
- `wifi_state`: `"CONNECTED" | "CONNECTING" | "DISCONNECTED"`
- `uptime`: `(millis() - bootTime) / 1000`
- `free_heap`: `ESP.getFreeHeap()` (bytes)
- `min_free_heap`: `ESP.getMinFreeHeap()` (bytes)
- `fw`: `"v1.2.0-esp32"`, `protocol`: `1`, `model`: `"WSG-01"`, `device_id`
- `radar_status`: `"OK" | "FAULT"`, `mic_status`: `"OK" | "FAULT"`, `sensors_ok`: boolean
- `rssi`: Wi-Fi RSSI (dBm)

### Commands Verified in Firmware `v1.2.0-esp32`
- `PING` -> `PONG`, `GET_STATUS`, `SCAN_WIFI`, `PROV_WIFI`, `FORGET_WIFI`, `GET_CONFIG`, `TEST_EMERGENCY`, `CANCEL_TEST`, `ACK_EMERGENCY`, `SET_LOG_LEVEL`.

---

## 2. Telemetry Fields Unsupported in `v1.2.0-esp32` (Targeted for `PROTOCOL_VERSION = 2`)

Mobile client `DeviceHealthService` already supports parsing the fields below cleanly while displaying `Not Supported` until future firmware `PROTOCOL_VERSION >= 2` emits them:

| Field | Proposed Key | Source Hardware / ESP-IDF API | Notes |
| :--- | :--- | :--- | :--- |
| **Battery SoC & Voltage** | `battery_pct`, `battery_mv`, `charging`, `power_source` | Battery ADC + charger `PG`/`STAT` pin | App refuses to fake percentages while `null` |
| **Reset Reason & WDT** | `reset_reason`, `wdt_resets` | `esp_reset_reason()` mapped cleanly (`POWERON`, `SW`, `TASK_WDT`, `BROWNOUT`) | Supplements app-side uptime-drop detection |
| **Microphone RMS & Clipping** | `mic_rms_db`, `mic_clip_pct`, `voice_inference` | I2S DMA RMS window + inference engine state | Currently diagnostic `micFault = true` |
| **Speaker Diagnostic ACK** | `TEST_SPEAKER` command + `{ "speaker_status": "OK" }` | GPIO25 PAM8403 tone + confirmation | Currently `UNSUPPORTED` in protocol v1 |
| **Internal Temperature** | `temp_c` | External NTC / onboard thermal sensor | ESP32 internal Hall/temp unreliable without calibration |
| **Offline Queue Depth** | `emg_queue_depth` | NVS/RAM pending ring buffer length | Pairs with ESP32 -> `/functions/v1/device-emergency-ingress` migration |
