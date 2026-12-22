# Phase 11A — Firmware Security Report

- **Audited Firmware:** `firmware/WashroomSafety_ESP32/WashroomSafety_ESP32.ino` (read-only; unmodified).
- **Required Firmware Hardening:**
  1. Remove `client.setInsecure()` (`WashroomSafety_ESP32.ino:321`) and pin Supabase/Cloudflare root CA via `WiFiClientSecure::setCACert(...)`.
  2. Replace direct `/rest/v1/*` `SUPABASE_ANON_KEY` POSTs with authenticated `/functions/v1/device-emergency-ingress`.
  3. Add NVS emergency ring buffer (`Preferences` / LittleFS), SNTP `configTime()`, replay sequence counters, and protocol version negotiation (`protoVer`).
