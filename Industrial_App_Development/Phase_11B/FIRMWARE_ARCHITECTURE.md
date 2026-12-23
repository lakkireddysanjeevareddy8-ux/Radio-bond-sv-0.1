# WSG-01 Phase 11B — Firmware Architecture Report

**Branch:** `phase-11b-secure-firmware-integration`  
**Baseline Commit:** `e75e08c1a32b007e413b0b10f7fe9bb3b2c134fa`  
**Prototype Firmware (Preserved):** `firmware/WashroomSafety_ESP32/WashroomSafety_ESP32.ino`  
**Experimental V2 Firmware:** `firmware/WashroomSafety_ESP32_V2_Experimental/WashroomSafety_ESP32_V2_Experimental.ino`

## 1. Microcontroller & Memory Architecture
- **V1 Prototype Target:** `ESP32-WROOM-32` (`esp32:esp32:esp32`), `PROTOCOL_VERSION = 1`, `FIRMWARE_VERSION = "v1.2.0-esp32"`.
- **V2 Experimental Target:** Dual-target conditional compilation via `board_config.h` supporting `ESP32-WROOM-32` (`WSG-01-REV1`) and future `ESP32-S3` custom PCB (`WSG-01-REV2-S3`).
- **Memory & Heap Telemetry:** V2 reports both `free_heap` (`ESP.getFreeHeap()`) and `min_free_heap` (`ESP.getMinFreeHeap()`) in every Protocol V2 heartbeat frame.

## 2. Subsystem Decomposition
1. **BLE GATT Server:** Preserves existing service UUID `4fafc201-1fb5-459e-8fcc-c5c9c331914b` and characteristics `26a8` (Command), `26a9` (Event), `26aa` (Status), `26ab` (Wi-Fi).
2. **Radar State Machine:** Deterministic 8-state monitor (`NO_PRESENCE`, `MOVING`, `STATIONARY`, `CHECK_IN_REQUIRED`, `EMERGENCY_PENDING`, `EMERGENCY_ACTIVE`, `SENSOR_FAULT`, `UNKNOWN`).
3. **Voice & Acoustic Processing:** INMP441 I2S missing-audio and clipping detection, speaker echo suppression gate, confidence filtering (`>= 0.85`), and 10s duplicate-trigger cooldown.
4. **Offline NVS Emergency Ring Buffer:** Bounded 12-slot `Preferences("wsg01_v2_q")` queue with FNV/CRC32 integrity verification.
5. **Verified TLS Cloud Ingress:** `WiFiClientSecure::setCACert(SUPABASE_ROOT_CA)` targeting `/functions/v1/device-emergency-ingress` with per-device `x-device-token`.
6. **Watchdog & Recovery:** 10s `esp_task_wdt` supervision and `esp_reset_reason()` diagnostic reporting.
