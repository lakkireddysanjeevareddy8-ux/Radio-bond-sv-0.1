# WSG-01 Phase 11C — Acoustic Qualification Report

## 1. INMP441 I2S & Voice Pipeline Architecture
- Pin isolation in `board_config.h`: `ESP32-WROOM-32` (`SCK=26, WS=25, SD=33`), `ESP32-S3` (`SCK=5, WS=6, SD=7`).
- `evaluateVoiceKeyword()` enforces:
  - Microphone health (`micOk && !missingAudioDetected && !clippingDetected`)
  - Speaker echo suppression (`now < speakerEchoSuppressUntilMs`)
  - Confidence gate (`VOICE_CONFIDENCE_THRESHOLD = 0.85f`)
  - Duplicate cooldown (`VOICE_DEDUP_COOLDOWN_MS = 10000UL`)
  - Supported keywords: `HELP`, `SAVE ME`, `EMERGENCY`

## 2. Acoustic Matrix Status
- Water noise, bathroom echo, SNR, distant voice, and live Edge Impulse inference benchmarks: **NOT TESTED** (physical acoustic bench test required).
