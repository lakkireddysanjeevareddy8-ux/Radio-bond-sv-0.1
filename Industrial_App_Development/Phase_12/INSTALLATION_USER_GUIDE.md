# WSG-01 Phase 12 — Installation User Guide

1. Open **SmartSenseWizard** in the WSG-01 mobile app (requires authenticated device owner).
2. Verify device BLE connection and sensor health (Stage 1).
3. Enter washroom dimensions (`length`, `width`, `height`) and fixture layout (Stages 2–3).
4. Leave the washroom empty, toggle empty confirmation, and run the 60–120 s environmental scan (Stage 4).
5. Perform the guided moving-person and stationary-person verification checks (Stages 5–6).
6. Run the microphone/noise check (`HELP`, `SAVE ME`, `EMERGENCY`) and emergency notification test (Stages 7–8).
7. Review proposed thresholds and save atomically to ESP32 NVS (Stage 9). Recalibrate if the device is relocated, washroom fixtures change, or repeated false presence occurs.
