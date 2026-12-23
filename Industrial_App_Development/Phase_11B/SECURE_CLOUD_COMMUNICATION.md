# WSG-01 Phase 11B — Secure Cloud Communication Report

## 1. Removal of Insecure TLS
- **V1 Prototype:** Uses `WiFiClientSecure::setInsecure()` and posts directly to `/rest/v1/emergency_events`. Preserved untouched for existing prototype compatibility.
- **V2 Experimental:** Removes `setInsecure()` completely and pins `SUPABASE_ROOT_CA` via `tlsClient.setCACert(SUPABASE_ROOT_CA)`.

## 2. Authenticated Edge Function Ingress
- **Endpoint:** `POST /functions/v1/device-emergency-ingress`
- **Headers:** `apikey`, `Authorization: Bearer <anon_key>`, `x-device-token: <provisioned_device_token>`
- **Secrets Policy:** `service_role` keys are never embedded in firmware.

## 3. Time Synchronization & Replay Protection
- SNTP sync initialized via `configTime(0, 0, "pool.ntp.org", "time.nist.gov")`.
- Each emergency record includes:
  - `external_event_id` (unique per incident)
  - `occurred_at_unix` (SNTP UTC epoch)
  - `replay_seq` (monotonic NVS-persisted counter)
  - `protocol_version: 2`
