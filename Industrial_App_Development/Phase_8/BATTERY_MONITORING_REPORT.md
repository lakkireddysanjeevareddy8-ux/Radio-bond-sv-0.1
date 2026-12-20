# WSG-01 Battery Monitoring & Runtime Estimation Report

**Module:** `app/src/services/DeviceHealthService.ts` (`evaluateBatteryHealth`)  
**Current Hardware Status:** WSG-01 firmware `v1.2.0-esp32` operates on **5V Mains Power (`MAINS`)** and does not expose battery ADC measurements (`batteryPct = null`, `batteryVoltageMv = null`).

---

## 1. Honest Measurement vs. Estimation Guarantees

- **Zero Fabricated Percentages:** When the active firmware omits `battery_pct` and `battery_mv`, `DeviceHealthService` marks battery monitoring **`Not Supported`** rather than synthesizing `100%` or static fallbacks.
- **Measured vs. Estimated Separation (`BatteryAssessment`):**
  - `measuredPct` / `measuredVoltageMv` / `isCharging`: populated **only** from verified ESP32 telemetry fields.
  - `estimatedRemainingHours`: `null` until at least **two valid battery samples spanning `>= 5 minutes` show real negative SoC delta (`pctDelta > 0`) while not charging**.
  - Whenever an estimate is displayed (`~X.Yh (Est.)`), `estimateBasis` explicitly discloses the observed discharge rate and notes that Wi-Fi & siren loads alter actual runtime.
- **Charging Abnormality Warning:** If SoC declines while `isCharging === true`, flags `CHARGING_ABNORMALITY` and recommends safe supply inspection (without unsafe battery charging advice).
- **Configurable Low-Battery Warning:** Triggered at `lowBatteryPct` (default `20%`) only when `isCharging !== true`.

---

## 2. Hardware & Firmware Prerequisites for Future Battery Runtime Support

To enable battery runtime estimation on a future battery-backed hardware revision:
1. **PCB:** Add a precision resistive voltage divider + ADC filter into an ESP32 ADC pin (plus charger `STAT`/`PG` GPIO sense line from TP4056/BQ25895/etc.).
2. **Firmware:** Calibrate Li-Ion/LiFePO4 OCV lookup curve (`battery_mv`, `battery_pct`, `charging`, `power_source`) and transmit inside periodic status JSON heartbeats.
