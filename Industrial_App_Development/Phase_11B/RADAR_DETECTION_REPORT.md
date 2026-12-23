# WSG-01 Phase 11B — Radar Detection Report

## 1. Deterministic 8-State Radar Machine
Implemented in `WashroomSafety_ESP32_V2_Experimental.ino`:
- `UNKNOWN` (initial boot state)
- `NO_PRESENCE` (confirmed absence while radar frames remain fresh)
- `MOVING` (active motion detected)
- `STATIONARY` (presence without movement)
- `CHECK_IN_REQUIRED` (stationary duration > `STATIONARY_CHECKIN_MS`, 10 min default)
- `EMERGENCY_PENDING` (check-in grace window > `CHECKIN_GRACE_WINDOW_MS`, 30 s, elapsed)
- `EMERGENCY_ACTIVE` (confirmed active emergency alarm)
- `SENSOR_FAULT` (no valid radar signal/frame within `RADAR_FAULT_TIMEOUT_MS`, 15 s)

## 2. Safety Invariants
1. **Sensor Fault vs Absence:** Loss of radar communication transitions to `SENSOR_FAULT`, never `NO_PRESENCE`.
2. **Stationary vs Medical Emergency:** Stationary presence triggers `CHECK_IN_REQUIRED` and a grace window before `EMERGENCY_PENDING`, avoiding false alarms from normal stillness.
