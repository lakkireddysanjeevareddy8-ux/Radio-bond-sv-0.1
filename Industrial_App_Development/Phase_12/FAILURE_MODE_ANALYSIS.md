# WSG-01 Phase 12 — Failure Mode Analysis

| Failure Mode | Detection | Safe System Response |
|---|---|---|
| Occupied room during empty scan | `userConfirmedEmpty: false` or `maxObserved > 80` or `unstable` | Calibration rejected; prompts retry |
| Radar UART disconnection | `radarConnected: false` or `RADAR_FAULT_TIMEOUT_MS` | Transitions to `SENSOR_FAULT` / blocks calibration commit |
| BLE interruption during apply | `bleConnected: false` | Rolls back; preserves previous NVS profile |
| Power loss during NVS save | Dual-slot CRC32 mismatch on boot (`loadCalibrationNvs`) | Restores backup slot and flags `RECALIBRATION_REQUIRED` |
| LD2410C readback mismatch | `readbackMatches: false` | Rolls back to previous profile |
| Unauthorized caregiver edit | `userRole !== 'owner'` or invalid BLE `token` | Rejected with `UNAUTHORIZED` |
| Emergency during calibration | `PIN_BUTTON_EMG` / `TEST_EMERGENCY` | Immediately triggers alarm without suppression |
