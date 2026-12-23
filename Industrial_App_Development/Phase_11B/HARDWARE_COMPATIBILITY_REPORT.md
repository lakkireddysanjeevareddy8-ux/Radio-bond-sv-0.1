# WSG-01 Phase 11B — Hardware Compatibility Report

## 1. Pin Assignment Isolation (`board_config.h`)
Prototype and custom PCB pinouts are strictly separated at compile time using `#if defined(CONFIG_IDF_TARGET_ESP32S3)`:

| Signal | ESP32-WROOM-32 (`WSG-01-REV1`) | ESP32-S3 (`WSG-01-REV2-S3`) |
|---|---|---|
| Radar Presence Out | GPIO 4 | GPIO 4 |
| Radar UART RX / TX | GPIO 16 / GPIO 17 | GPIO 17 / GPIO 18 |
| Emergency Button | GPIO 14 | GPIO 14 |
| Buzzer | GPIO 18 | GPIO 21 |
| Status LED | GPIO 2 | GPIO 48 |
| I2S SCK / WS / SD | GPIO 26 / 25 / 33 | GPIO 5 / 6 / 7 |
| Speaker Amp Enable | `-1` (Unsupported) | GPIO 15 |

## 2. Unsupported Hardware Metric Policy
- `WSG_BATTERY_MONITORING_SUPPORTED` is `0` on the V1 prototype.
- Protocol V2 explicitly emits `battery_pct: null`, `battery_mv: null`, `charging: null`, and `power_source: "MAINS"` rather than fabricating readings.
- `speaker_diag` emits `"UNSUPPORTED"` when `WSG_SPEAKER_AMP_SUPPORTED == 0`.
