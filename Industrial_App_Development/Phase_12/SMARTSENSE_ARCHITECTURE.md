# WSG-01 Phase 12 — WSG SmartSense Architecture

- **Branch:** `phase-12-intelligent-washroom-calibration`
- **Firmware Extension:** `firmware/WashroomSafety_ESP32_V2_Experimental/` (V1 prototype preserved untouched)
- **App Services & UI:** `SmartSenseCalibrationService.ts`, `SmartSenseWizardScreen.tsx`, `BathroomDesignerScreen.tsx`, `types/bathroom.ts`, Build `9` (`versionCode: 9`)
- **Backward Compatibility:** Protocol V1 and V2 heartbeats remain supported (`cal_status` is optional in Protocol V2).
- **Safety Invariant:** Calibration never suppresses emergency triggers (`PIN_BUTTON_EMG`, `TEST_EMERGENCY`, or active alarms), and uncalibrated devices display `Limited Protection — Calibration Required`.
