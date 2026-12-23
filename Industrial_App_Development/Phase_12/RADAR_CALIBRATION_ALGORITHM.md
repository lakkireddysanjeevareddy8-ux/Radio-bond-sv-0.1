# WSG-01 Phase 12 — Radar Calibration Algorithm

Implemented in `SmartSenseCalibrationService.proposeCalibrationProfile()` and `WashroomSafety_ESP32_V2_Experimental.ino`:
1. **Inputs:** 60–120 s empty-room scan (`userConfirmedEmpty: true`, `unstable: false`, `radarConnected: true`), per-gate moving & stationary maxima across LD2410C gates `0..8`.
2. **Threshold Bounds:** Clamped strictly to `10..95` for moving gates and `10..85` for stationary gates (preserving small human/breathing motion). Gates are never automatically disabled.
3. **Max Distance Gate:** Derived from room length (`Math.ceil(length / 0.75) + 1`, clamped to `2..8`).
4. **Apply & Readback:** Requires both moving and stationary human validation (`human_verified: true`), writes LD2410C parameters via `0x0060`/`0x0064`, reads back via `0x0061`, and rolls back atomically on mismatch.
