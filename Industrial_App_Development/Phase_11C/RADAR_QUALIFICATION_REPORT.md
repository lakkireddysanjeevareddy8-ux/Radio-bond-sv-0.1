# WSG-01 Phase 11C — Radar Qualification Report

## 1. Deterministic 8-State Architecture
`NO_PRESENCE`, `MOVING`, `STATIONARY`, `CHECK_IN_REQUIRED`, `EMERGENCY_PENDING`, `EMERGENCY_ACTIVE`, `SENSOR_FAULT`, `UNKNOWN`.

## 2. Configurable Parameters (Persisted in NVS `wsg01_v2_cfg`)
- `stationary_checkin_sec`: default `600` s (`WSG_DEFAULT_STATIONARY_CHECKIN_SEC`)
- `checkin_grace_sec`: default `30` s (`WSG_DEFAULT_CHECKIN_GRACE_SEC`)
- `sensitivity`: default `7` (`WSG_DEFAULT_RADAR_SENSITIVITY`)
- `RADAR_FAULT_TIMEOUT_MS`: `15000` ms (transitions to `SENSOR_FAULT`, never `NO_PRESENCE`)

## 3. Physical Qualification Status
- Empty washroom, moving/stationary transitions, reflection immunity, and radar restart recovery: **NOT TESTED** (physical bench test required).
- Safety invariant enforced in code: stationary presence alone never triggers an immediate medical emergency without passing through `CHECK_IN_REQUIRED` and `CHECKIN_GRACE_WINDOW`.
