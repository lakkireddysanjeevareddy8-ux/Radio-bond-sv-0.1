# WSG-01 Phase 2B Edge Function Integration Report

**Deno Runtime Execution Status:** **BLOCKED Locally** (`deno` binary not installed on workstation).  
**Jest Node/Mock Verification Status:** Executed against real exported handlers (`handleDeviceEmergencyIngress`, `handleEmergencyPushDispatch`, `handleEscalateEmergency`) — **all tests pass**.

---

## 1. Local Deno & Live HTTP Suites Authored

1. `supabase/functions/device-emergency-ingress/index.test.ts` (`Deno.test`)
   - Tests authentic Deno `Request` / `WebCrypto` SHA-256 verification, network push outage resiliency (event remains persisted, outbox row created), and duplicate suppression.
2. `tests/integration/backendSecurity.integration.mjs` (`node` + live HTTP `fetch`)
   - Drives real HTTP requests against `http://127.0.0.1:54321/functions/v1/device-emergency-ingress` for missing tokens (`401`), concurrent duplicates (`1` row), secret rotation (`401` on old secret), and cross-tenant protections.

---

## 2. Phase 2B Ingress Hardening Verified (Handler Level)

| Scenario | Verified Handler Behavior | Verified Condition |
| :--- | :--- | :--- |
| Valid emergency + uptime timestamp | `200`, separates `UUID` from `external_event_id`, stores `hardware_uptime_sec`, uses `server_received_at` for `detected_at` | Jest (`phase2aBackendSecurity.test.ts`) + live test script ready |
| Missing / invalid / unclaimed token | `401 AUTH_FAILED` / `403 DEVICE_UNCLAIMED`, zero secret leakage | Jest |
| Malformed / oversized (`>16KB`) / bad lat-lng | `400` / `413` | Jest |
| Duplicate & concurrent duplicate race | `200 duplicate: true, pushDispatched: false`; handles `23505` cleanly | Jest |
| Concurrent distinct emergencies | Independent `external_event_id`s both store & both push | Jest |
| **Firmware reboot monotonic collision** | Previously closed (`resolved`/`cancelled`) event with matching `external_event_id` >60s old disambiguates as `<id>#reboot-<nowMs>` so post-reboot alarm is NEVER discarded | **New in Phase 2B** — Jest (`phase2bSecurityHardening.test.ts`) |
| Replayed nonces, expired timestamps, rate limits | `409 REPLAY_REJECTED`, `400 INVALID_TIMESTAMP`, `429 RATE_LIMITED` | Jest |
| **Temporary DB failure** | Returns `500 PERSISTENCE_FAILED`, zero credential leakage | **New in Phase 2B** — Jest (`phase2bSecurityHardening.test.ts`) |
| **Notification outage / network retry** | `emergency_events` remains persisted (`status: 'active'`), `pushDispatched: false`, failed push enqueued to `emergency_notification_outbox` | **New in Phase 2B** — Jest (`phase2bSecurityHardening.test.ts`) |
| Test emergency isolation | Excluded from caregivers across ingress, push dispatch, and escalation | Jest |

---

## 3. Remaining Legacy Firmware Limitations

- Firmware `WSG01_NimBLE_Connection_Test.ino` uses monotonic `millis()/1000` timestamps (`< 1e9`), lacks an `NVS` persisted boot counter in `eventId`, does not send `apikey` (requires `--no-verify-jwt` gateway flag on `device-emergency-ingress` unless firmware is updated), and still uses prototype TLS settings until coordinated firmware Phase update.
