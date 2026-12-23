# WSG-01 Phase 11C — Emergency State Machine Report

Verified transitions in `WashroomSafety_ESP32_V2_Experimental.ino`:
- **Normal Monitoring:** `NO_PRESENCE` <-> `MOVING` <-> `STATIONARY`
- **Inactivity Check-In:** `STATIONARY` (> `g_stationaryCheckinMs`) -> `CHECK_IN_REQUIRED`
- **No Response / Escalation:** `CHECK_IN_REQUIRED` (> `g_checkinGraceMs`) -> `EMERGENCY_PENDING` -> `EMERGENCY_ACTIVE`
- **Manual / Voice / Test Trigger:** `triggerEmergency(source, isTest)` -> `EMERGENCY_ACTIVE` + `activateLocalAlarm(true)` + NVS enqueue + BLE event
- **Valid Test Cancellation:** `CANCEL_TEST` clears `g_isTestEmergency`, silences alarm, resets state
- **Remote Acknowledgement:** `ACK_EMERGENCY` emits `ACKNOWLEDGED` without cancelling an active non-test physical alarm
- **Sensor Failure:** `now - g_lastRadarFrameMs > RADAR_FAULT_TIMEOUT_MS` -> `SENSOR_FAULT` (distinct from `NO_PRESENCE`)
