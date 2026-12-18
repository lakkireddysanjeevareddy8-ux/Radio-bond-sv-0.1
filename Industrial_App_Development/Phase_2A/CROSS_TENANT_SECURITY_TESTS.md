# WSG-01 Phase 2A Cross-Tenant & Security Test Matrix

**Test File:** `app/src/services/__tests__/phase2aBackendSecurity.test.ts`  
**Execution Mode:** Isolated in-memory Postgres/RLS/constraint simulator (`SimulatedMigration12Database`) enforcing Migration `12_phase2a_security_and_ingress.sql` rules alongside real exported Edge Function handlers (`handleDeviceEmergencyIngress`, `handleEmergencyPushDispatch`, `handleEscalateEmergency`) and mobile service classes (`SecureTokenStorage`, `EscalationEngineService`, `useDeviceStore`). Zero production systems or credentials contacted.

---

## Scenario Coverage Summary (All 19 Mandatory Scenarios + Migration Static Verification)

| # | Required Scenario | Test Assertion(s) in `phase2aBackendSecurity.test.ts` | Observed Outcome |
| :--- | :--- | :--- | :--- |
| 1 | **Valid registered device** | `test('1. Valid registered device...')` verifies token SHA-256 auth, UUID vs `WSG-A1-42000-1` split, uptime `42` -> `hardware_uptime_sec: 42`, owner + active caregiver push with `emergency_alerts_v2`. | Passed |
| 2 | **Missing device token** | `test('2. Missing device token...')` expects `401 AUTH_FAILED`, `0` DB rows, `0` pushes. | Passed |
| 3 | **Incorrect device token** | `test('3. Incorrect device token...')` rejects mismatched token and missing `device_secrets` entry (`401`) with no secret text echoed in body. | Passed |
| 4 | **Unclaimed device** | `test('4. Unclaimed device...')` rejects ingress (`403 DEVICE_UNCLAIMED`), hides `WSG-UNCLAIMED` from RLS `SELECT`, blocks `upsert_device_secret` without `p_claim_proof`. | Passed |
| 5 | **Unauthorized user** | `test('5 & 8. Unauthorized user & cross-account access...')` verifies Owner B calling `emergency-push-dispatch` on Owner A's `WSG-A1` receives `403`. | Passed |
| 6 | **Unauthorized caregiver** | `test('6 & 18. Credential isolation...')` & `test('16...')` block caregiver from `get_owner_device_secret`, direct `device_secrets` read (`42501`), and `cancelled`/`resolved` updates (`42501`). | Passed |
| 7 | **Revoked caregiver** | `test('7. Revoked caregiver...')` confirms disabled/revoked contact (`CAREGIVER_REVOKED`) gets `0` RLS emergency rows, `0` escalations, and stale `device_push_tokens` rows are excluded. | Passed |
| 8 | **Cross-account emergency access** | `test('5 & 8...')` confirms Owner B sees `0` Owner A emergencies via RLS and Owner B's caregiver (`CAREGIVER_UNRELATED`) gets `403` calling `escalate-emergency` on Owner A's event. | Passed |
| 9 | **Cross-account notification token access** | `test('9. Cross-account notification token injection...')` rejects Owner B inserting `device_push_tokens` for `WSG-A1` (`42501`) and asserts `EscalationEngineService` never issues unscoped `device_push_tokens` queries. | Passed |
| 10 | **Duplicate emergency submission** | `test('10 & 11. Duplicate and concurrent...')` sequential retry returns `200`, `duplicate: true`, `pushDispatched: false`. | Passed |
| 11 | **Concurrent duplicate submissions** | `test('10 & 11...')` fires two simultaneous POSTs with identical `(device_id, external_event_id)`, verifies `23505` race handling yields `1` DB row and `1` Expo push batch. | Passed |
| 12 | **Multiple simultaneous emergencies** | `test('12. Multiple simultaneous distinct emergencies...')` fires `WSG-A1-VOICE-1` and `WSG-A1-RADAR-2` concurrently, confirming both store (`2` rows) and both dispatch (`2` pushes). | Passed |
| 13 | **Replayed requests** | `test('13. Replayed timestamps, reused nonces...')` rejects stale ISO timestamp (`-30m` -> `409`), reused `nonce` (`409`), and flood (`429`). | Passed |
| 14 | **Invalid timestamps** | `test('14 & 15. Invalid timestamps...')` rejects `-10`, `'not-a-date'`, and `+1h` future with `400 INVALID_TIMESTAMP`. | Passed |
| 15 | **Malformed emergency payloads** | `test('14 & 15...')` rejects `>16KB` body (`413`), malformed JSON (`400`), and `location_lat: 200` (`400`). | Passed |
| 16 | **Unauthorized acknowledgment or cancellation** | `test('16...')` blocks stranger ACK (`42501`) and caregiver cancel (`42501`), while allowing active caregiver ACK (`acknowledged`). | Passed |
| 17 | **Test emergency isolation** | `test('17. Test emergency isolation...')` verifies ingress pushes only to owner, `escalate-emergency` returns `isolatedTestEvent: true`, and `EscalationEngineService.startEscalation` suppresses countdown. | Passed |
| 18 | **Credential exposure through database queries** | `test('6 & 18...')` proves `devices` omits `device_token`, `device_secrets` blocks client `SELECT` (`42501`), and `transfer_device_ownership` cuts off old owner credential access immediately. | Passed |
| 19 | **Valid owner and caregiver workflows** | `test('19...')` & `test('16...')` validate `SecureTokenStorage` save/sync/recover via owner RPCs, `useDeviceStore.transferOwnership`, and active caregiver alarm acknowledgment. | Passed |
| 20 | **Static SQL migration validation** | `test('20. Migration 12 SQL integrity check...')` checks non-comment SQL in Migration `12` and its rollback script. | Passed |
