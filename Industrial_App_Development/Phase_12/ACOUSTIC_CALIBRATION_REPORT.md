# WSG-01 Phase 12 — Acoustic Calibration Report

- **Service:** `SmartSenseCalibrationService.evaluateAcousticCalibration()`
- **Evaluated Metrics:** Background RMS (dB), keyword peak SNR (`>= 8.0 dB` required), clipping detection, microphone hardware health, speaker echo interference, and controlled keyword recognition (`HELP`, `SAVE ME`, `EMERGENCY`).
- **Privacy Guarantee:** `rawAudioRetained: false` — raw washroom audio is never retained or uploaded by default.
- **Physical Status:** Live INMP441 bathroom acoustic matrix (water/fan noise, echoes) remains **NOT TESTED** without physical hardware.
