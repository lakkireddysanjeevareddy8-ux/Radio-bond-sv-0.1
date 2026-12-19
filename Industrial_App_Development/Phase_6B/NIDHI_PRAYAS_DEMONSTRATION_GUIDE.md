# WSG-01 Phase 6B — NIDHI-PRAYAS 2-Minute Live Demonstration Guide

> **Integrity Rule:** Every live demonstration step MUST honestly distinguish validated prototype hardware capabilities from diagnostic or future modules. Voice keyword inference is disabled by default in the current ESP32 diagnostic firmware and must **not** be falsely presented as an active production AI model unless enabled and pre-verified on the demo unit. Label all live triggered emergencies explicitly as **TEST EMERGENCY**.

---

## Pre-Demo Staging Checklist (15 Minutes Before Evaluators Arrive)

1. Power WSG-01 ESP32 prototype via USB power bank or safe mains adapter inside the tabletop mock washroom enclosure.
2. Confirm standalone `app-debug.apk` (zero laptop/Metro needed) is open/signed in on **Phone 1 (Owner)** and **Phone 2 (Caregiver)**.
3. Verify Phone 1 Dashboard shows:
   - Bluetooth: **Connected**
   - Wi-Fi: **Connected** (dedicated hotspot/demo router SSID)
   - Radar (`LD2410C`): **OK**
   - Microphone: **OK** (`Voice Inference: Diagnostic / Disabled` shown transparently)
   - **Monitoring Readiness** (`Emergency Alert Settings`): show real permission checks honestly.
4. Set Phone Alarm volumes to ~80% so `USAGE_ALARM` siren is clearly audible.

---

## 2-Minute Live Evaluation Script

- **0:00 – 0:25 | Architecture & Radar Presence (`Phone 1`):**
  - Wave hand / move in front of the LD2410C 24 GHz mmWave sensor inside the enclosure.
  - Show live presence/movement telemetry updating cleanly on Phone 1 without false camera imagery (privacy-first non-optical sensing).
- **0:25 – 0:45 | Local Hardware Safety & Microphone Integrity (`Device + Phone 1`):**
  - Point out Hardware Diagnostics screen: `PING` -> verified hardware `PONG` RTT, Radar health, and honest reporting that on-device voice keyword inference is currently in diagnostic mode (explaining how local buzzer + voice prompt operate on-device independently of Wi-Fi).
- **0:45 – 1:15 | Minimized / Locked Test Emergency & Siren (`Phone 1` & `Phone 2`):**
  - Lock Phone 1 (after minimizing app to prove background `connectedDevice` foreground service operation).
  - Tap **Trigger Test Emergency** (`TEST_EMERGENCY` — clearly badged `TEST EMERGENCY DRILL`) from Phone 1 or physical test button.
  - Demonstrate WSG-01 local buzzer + Phone 1 waking / sounding `USAGE_ALARM` siren + Caregiver notification delivery on Phone 2 (without Phone 2 ever pairing via Bluetooth).
- **1:15 – 1:40 | Caregiver Synchronized Response:**
  - On Phone 2, tap **ACKNOWLEDGE EMERGENCY (RESPONDING)** -> show **Server Confirmed** vs local mobile silence, explaining that the ESP32 physical buzzer intentionally continues until on-site reset/resolve (`physical_alarm_silenced: false`).
  - Show Phone 1 reflecting Caregiver's responding identity and cancelling unattended escalation.
- **1:40 – 2:00 | Resilience & Recovery (`Connection Continuity`):**
  - Toggle Bluetooth off on Phone 1 and back on (or disconnect power briefly) -> show bounded reconnection and honest `DISCONNECTED` / `RECONNECTING` / `CONNECTED` states without fake `"All Clear"` banners.
  - Close cleanly by explaining Force Stop vs OS background recovery and non-certification safety framing (`monitoring aid`, not medical device).
