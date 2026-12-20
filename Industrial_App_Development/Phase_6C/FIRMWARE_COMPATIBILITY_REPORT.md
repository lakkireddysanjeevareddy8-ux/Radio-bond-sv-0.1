# WSG-01 ESP32 Firmware Communication Compatibility Audit

**Phase:** 6C — Firmware Protocol Verification (Read-Only Audit)  
**Firmware Audited:** `firmware/WashroomSafety_ESP32/WashroomSafety_ESP32.ino`  
**Firmware Version Header:** `v1.2.0-esp32` (`PROTOCOL_VERSION = 1`)  
**Policy:** Existing firmware source files were **not** modified or flashed during Phase 6C.

---

## 1. Verified Compatible Protocol Contracts

1. **Product & GATT Service UUIDs (`WashroomSafety_ESP32.ino` lines 45–56)**
   - Service UUID: `4fafc201-1fb5-459e-8fcc-c5c9c331914b`
   - Provision / Command Characteristic (`CHAR_PROVISION_UUID`): `beb5483e-36e1-4688-b7f5-ea07361b26a8`
   - Status Notification Characteristic (`CHAR_STATUS_UUID`): `beb5483e-36e1-4688-b7f5-ea07361b26a9`
   - Event Log Characteristic (`CHAR_EVENT_LOG_UUID`): `beb5483e-36e1-4688-b7f5-ea07361b26aa`
   - Config Characteristic (`CHAR_CONFIG_UUID`): `beb5483e-36e1-4688-b7f5-ea07361b26ab`
   - **Mobile & Native Parity:** Matches `bluetoothService.ts` and `WSGConnectedDeviceService.kt` UUIDs identically.

2. **Emergency Event IDs & BLE Trigger / Acknowledgement Flow**
   - `sendEmergency()` (`lines 558–590`) generates deterministic event identifiers (`generateEmergencyEventId()`) and emits JSON notifications on `pEventLogChar` and `pStatusChar`.
   - `acknowledgeEmergency(ackId)` (`lines 592–625`) updates internal gadget state and emits `ACKNOWLEDGED` notifications over BLE when acknowledged locally.
   - `loop()` state machine (`STATE_INACTIVE_DETECTED -> STATE_NO_RESPONSE -> STATE_ALARM`, `lines 2580–2660`) drives GPIO 18 buzzer + GPIO 2 status LED **100% locally offline** even when Wi-Fi and BLE are disconnected.

3. **Commands Verified Present in Firmware**
   - Authenticated command channel handles `GET_STATUS`, `PING`, `SCAN_WIFI`, `PROV_WIFI`, `FORGET_WIFI`, `TEST_EMERGENCY`, `CANCEL_TEST`, `ACK_EMERGENCY`.

---

## 2. Verified Gaps Requiring a Coordinated Firmware Update (Before Commercial Cloud Production)

| Area | Current Behavior in `WashroomSafety_ESP32.ino` | Required Firmware Contract for Live Authenticated Cloud Delivery | Risk Without Firmware Update |
| :--- | :--- | :--- | :--- |
| **HTTP Cloud Endpoint** | `HTTP_JOB_EMERGENCY` (`lines 343–401`) sends directly to `/rest/v1/emergency_events` and `/rest/v1/emergencies` using static `Bearer SUPABASE_ANON_KEY` | Update URL to `/functions/v1/device-emergency-ingress` with headers `x-device-id` and `x-device-token` (device pairing token) and JSON `{ deviceId, eventId, trigger, timestamp, isTest }`; discontinue legacy `device_health` direct writes (`lines 402–415`) in favor of authenticated heartbeat/ingress | Phase 2A RLS (`Migration 12`) blocks unauthenticated anonymous `INSERT` on `emergency_events` & `emergencies`; direct REST writes fail with `401/42501` |
| **Pre-NTP Timestamp** | `sendEmergency()` sets `doc["timestamp"] = String(millis())` (`line 584`) before/without NTP sync | Include both `timestamp` (Unix epoch only if synced) and explicit `uptime_ms` / `hardware_uptime_sec` plus monotonic boot counter or NTP-synced ISO timestamp | Already mitigated cleanly on server by Migration 14/15 `ingest_emergency_atomic()` storing `hardware_uptime_sec` separately from `received_at`, while disambiguating reboots cleanly |
| **BLE Offline Event Queue** | `notifyChar()` returns immediately without buffering if `!bleClientConnected` (`line 566`) | Implement a small NVS/RAM ring buffer of unacknowledged emergencies replayed sequentially when the phone reconnects and completes token auth | Events occurring while phone is briefly out of BLE range rely exclusively on the Wi-Fi cloud path until reconnected |
| **Mobile Ack -> Device Sync** | Cloud/caregiver `acknowledge_emergency_synchronized` updates Supabase (`physical_alarm_silenced: false`) | Add optional cloud polling or MQTT/WebSocket feedback if display of "Caregiver Responding" on gadget LED/OLED is desired; keep physical alarm active until local reset | Compliant with safety rule: remote caregiver acknowledgment must never silence the physical buzzer on-site |
| **Voice Keyword Inference** | Disabled in diagnostic `v1.2.0-esp32` firmware; radar presence (`PIN_RADAR_OUT` GPIO 4) + manual button (`PIN_BUTTON_EMG` GPIO 14) active | Re-enable validated DSP keyword engine only in dedicated voice-qualified firmware release | Dashboard displays `Voice Recognition: Disabled (Diagnostic FW)` accurately |

---

## 3. Impact on Phase 6C Demonstration

- **BLE + Native Android + Local Alarm:** Works directly with current `v1.2.0-esp32` firmware for single-phone BLE connection, local physical siren, foreground/background BLE reception, and Android alert presentation.
- **Multi-Phone Cloud Path During Demo Without Re-Flashing:** Because `v1.2.0-esp32` targets `/rest/v1/emergency_events` instead of `/functions/v1/device-emergency-ingress`, unattended ESP32-to-cloud remote triggering across locked caregiver phones requires either updating those 3 HTTPS lines in a future firmware release (post-approval) OR triggering an authenticated cloud ingress event from the paired owner app / test script when demonstrating remote caregiver delivery.
