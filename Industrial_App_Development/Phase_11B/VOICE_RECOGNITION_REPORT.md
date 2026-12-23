# WSG-01 Phase 11B — Voice Recognition & Acoustic Health Report

## 1. Acoustic Health Diagnostics
`VoiceHealth` struct tracks:
- `micOk` and `missingAudioDetected` (reported as `mic_status: "OK" | "FAULT"`)
- `clippingDetected` (I2S saturation detection)
- `inferenceActive` (reported as `voice_inference: "ACTIVE" | "DISABLED"`)
- `inferenceErrorCount` (tracks Edge Impulse runtime recovery)

## 2. False-Trigger & Echo Suppression
- **Confidence Gate:** `VOICE_CONFIDENCE_THRESHOLD = 0.85f` for emergency keywords (`HELP`, `SAVE ME`, `EMERGENCY`).
- **Speaker Echo Gate:** `speakerEchoSuppressUntilMs` suppresses microphone keyword triggers while local speaker announcements are playing.
- **Duplicate Cooldown:** `VOICE_DEDUP_COOLDOWN_MS = 10000UL` prevents repeated triggers from a single spoken phrase.
