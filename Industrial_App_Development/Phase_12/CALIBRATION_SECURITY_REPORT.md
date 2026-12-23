# WSG-01 Phase 12 — Calibration Security Report

- **Owner-Only Authorization:** `SmartSenseCalibrationService.applyCalibrationWithVerification()` rejects `userRole !== 'owner'` (`UNAUTHORIZED_CAREGIVER`), and V2 BLE commands (`CALIB_START_SCAN`, `CALIB_APPLY`, `CALIB_ROLLBACK`) require `verifyCommandToken()`.
- **Parameter Validation:** Rejects gate thresholds outside `10..95`, `maxGate` outside `2..8`, and unverified profiles (`human_verified: false`).
- **Atomic NVS Persistence:** Dual-slot A/B commit (`cal_a`, `cal_b`, `cal_slot`) with CRC32 checksum verification (`loadCalibrationNvs()`), automatically rolling back to the previous known-good profile on corruption or interrupted write.
