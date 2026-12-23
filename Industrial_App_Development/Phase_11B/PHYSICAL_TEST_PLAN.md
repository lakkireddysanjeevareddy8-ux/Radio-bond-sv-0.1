# WSG-01 Phase 11B — Physical Test Plan

All physical hardware tests remain `NOT EXECUTED` until bench qualification with a WSG-01 prototype and an Android handset:

1. **V1 Prototype Preservation Check:** Verify existing flashed `v1.2.0-esp32` gadget connects, pairs, provisions Wi-Fi, and sends Protocol V1 heartbeats to Build 8 APK without regression.
2. **V2 Experimental Compile & Bench Flash:** Compile `WashroomSafety_ESP32_V2_Experimental` with `arduino-cli` on a test unit (never overwrite the primary demo unit without backup).
3. **Verified TLS & Edge Ingress:** Trigger test emergency with valid `x-device-token` and confirm HTTP 200/201 from `/functions/v1/device-emergency-ingress`.
4. **Offline NVS Queue Drain:** Disconnect router Wi-Fi, trigger emergency, confirm local buzzer activates immediately, reconnect Wi-Fi, and verify queued record drains and pops (`emg_queue_depth` returns to `0`).
5. **Radar Fault vs Absence:** Disconnect radar signal pin for >15 s and confirm `radar_state` transitions to `SENSOR_FAULT` (not `NO_PRESENCE`).
6. **Watchdog & Reset Telemetry:** Trigger controlled WDT reset and confirm `reset_reason: "TASK_WDT"` appears in the next Protocol V2 heartbeat.
