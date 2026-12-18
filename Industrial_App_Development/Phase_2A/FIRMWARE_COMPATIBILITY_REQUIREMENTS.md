# WSG-01 Phase 2A Firmware Compatibility Requirements

> **Important:** Per Phase 2A constraints, **zero edits were made to ESP32 firmware** (`firmware/WashroomSafety_ESP32/WSG01_NimBLE_Connection_Test.ino`), PCB files, or enclosure files during this phase. Firmware integration is scheduled separately once approved.

---

## 1. Existing Firmware Behavior Verified in Source (`WSG01_NimBLE_Connection_Test.ino`)

- **BLE Pairing & Commands:** Preserved 100% backward-compatible BLE UUIDs (`beb5483e-36e1-4688-b7f5-ea07361b26a8`), 32-byte pairing token flow, `TEST_EMERGENCY`, `CANCEL_TEST`, `ACK_EMERGENCY`, `GET_STATUS`, and `PROV_WIFI`.
- **Cloud HTTPS Ingress (`sendEmergencyToBackend`, lines 285–335):**
  - Sends `x-device-id` and `x-device-token` HTTP headers along with `"deviceId"`, `"eventId"` (`"<id>-<millis>-<cnt>"`), and `"timestamp": millis() / 1000`.
  - **Known Compatibility Gaps Requiring Firmware Phase Follow-Up (Do NOT Expect Cloud HTTPS Success Until Completed):**
    1. **Cloud Endpoint Configuration:** Firmware constant/URL must point to the deployed Supabase project URL `/functions/v1/device-emergency-ingress`.
    2. **Supabase Gateway `apikey` Header (if Verify-JWT is disabled/enabled on Supabase API gateway):** Requests routed through Supabase Edge API gateway typically require `apikey: <EXPO_PUBLIC_SUPABASE_ANON_KEY>` (safe public publishable key, **NEVER** `service_role` key!) in addition to `x-device-id` and `x-device-token`, depending on project Edge Function gateway configuration (`--no-verify-jwt` flag on deployment vs `apikey` header).
    3. **Time Synchronization:** Firmware currently sends `millis() / 1000` (uptime seconds since boot). Phase 2A `device-emergency-ingress` explicitly accommodates this safely (`< 1_000_000_000` stored in `hardware_uptime_sec`, `detected_at` set to `server_received_at`). However, for strict cryptographic replay window enforcement without relying solely on `nonce` / `(device_id, eventId)`, future firmware should optionally sync SNTP UTC time when Wi-Fi is connected (`configTime(...)`) and send a unique per-boot UUID/counter `eventId` + `nonce`.
    4. **TLS Certificate Verification:** Firmware must configure the Supabase/Cloudflare root CA certificate (`setCACert(...)`) rather than insecure TLS before production launch.

---

## 2. Zero Breaking Changes for Existing BLE Operations

- Mobile BLE commands, MTU negotiation, Wi-Fi provisioning, radar telemetry, microphone diagnostics, and Smart Bathroom 3D Setup remain unaltered and compatible with current V1/V2/V3 firmware.
