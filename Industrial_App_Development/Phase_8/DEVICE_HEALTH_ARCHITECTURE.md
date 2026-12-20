# WSG-01 Centralized Device Health Architecture

**Phase:** 8 — Advanced Device Health Monitoring, Hardware Diagnostics & Fault Detection  
**Branch:** `phase-8-device-health-diagnostics`  
**Primary Module:** `app/src/services/DeviceHealthService.ts`  
**Database Schema:** `docs/migrations/21_phase8_device_health_history.sql` (`_rollback.sql`)

---

## 1. Architectural Separation: Device Health vs. Physical Safety

WSG-01 strictly separates **equipment diagnostic health** from **occupant emergency safety**:
- **Emergency Safety State** (`DashboardScreen.tsx`, `device_events` / `emergency_events`): Tracks human occupancy, fall/stillness alarms, and physical emergency triggers. Never silenced or suppressed by diagnostic checks.
- **Device Health Assessment** (`DeviceHealthService.assessDeviceHealth()`): Evaluates gadget hardware sensors, link reliability, power measurements, and heap headroom using **six deterministic states**:
  1. `OPERATIONAL` — Verified fresh telemetry; radar, audio/comms, memory, and sync queues are healthy.
  2. `LIMITED_FUNCTIONALITY` — Primary radar monitoring is active, while microphone capture or voice keyword inference is `FAULT` / `DISABLED`.
  3. `ATTENTION_REQUIRED` — Non-fatal warnings detected (stale telemetry `> 90s`, low heap `< 40 KB` or watermark `< 24 KB`, low battery `<= 20%`, repeated BLE/Wi-Fi drops, unexpected restarts, excessive pending emergencies, or protocol mismatch).
  4. `CRITICAL_FAULT` — Critical hardware fault (`RADAR_COMM_FAILURE`) or failed emergency synchronization (`FAILED_EMERGENCY_SYNC`).
  5. `OFFLINE` — Both local BLE and remote cloud heartbeats unavailable after prior contact.
  6. `UNKNOWN` — No verified sensor telemetry has arrived yet (including bare BLE links prior to the first verified heartbeat).

---

## 2. Normalized Telemetry Matrix & Non-Fabrication Guarantee

`DeviceHealthService.collectNormalizedMetrics()` maps all 20 required hardware telemetry signals from real ESP32 BLE payloads and app stores, returning `Not Supported` (when firmware `v1.2.0-esp32` does not emit the metric) or `Unavailable` (when supported but currently absent) — never generating synthetic defaults:

| Signal | Firmware `v1.2.0-esp32` Source | App Display When Absent |
| :--- | :--- | :--- |
| **Battery % / Voltage (mV) / Charging** | Not emitted (`battery_pct` / `battery_mv` / `charging` future v2+) | `Not Supported` |
| **Power Input Source** | `MAINS` (or `BATTERY` if voltage/SoC present) | `Unavailable` |
| **Internal Temperature** | Not emitted in `v1.2.0-esp32` | `Not Supported` |
| **Radar Communication** | `radar_status` (`OK` / `FAULT`) | `Unavailable` |
| **Microphone Status** | `mic_status` (`OK` / `FAULT`) | `Unavailable` |
| **Audio Inference Status** | `voiceInferenceStatus` (`DISABLED` on diagnostic FW) | `DISABLED` |
| **Speaker Diagnostic** | `Not Supported` in protocol v1 (`TEST_EMERGENCY` buzzer instead) | `Not Supported` |
| **BLE RSSI & Wi-Fi RSSI** | Real `session.device.rssi` / `WiFi.RSSI()` | `Unavailable` |
| **Firmware & Protocol Version** | `fw`, `protocol` | `Unavailable` |
| **Uptime / Free Heap / Min Free Heap** | `uptime`, `ESP.getFreeHeap()`, `ESP.getMinFreeHeap()` | `Unavailable` |
| **Reset Reason / Emergency Queue Depth** | Not emitted in `v1.2.0-esp32` | `Not Supported` / client outbox count |
| **Last Device Comm & Cloud Heartbeat** | Verified timestamp of last BLE frame / Supabase heartbeat | `Unavailable` |
