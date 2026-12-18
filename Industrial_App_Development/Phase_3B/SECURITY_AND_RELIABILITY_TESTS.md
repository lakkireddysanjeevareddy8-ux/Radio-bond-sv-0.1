# WSG-01 Phase 3B — Security & Reliability Tests Report

## 1. Automated Unit & Security Tests Added (`phase3bFamilySafetyNetwork.test.ts`)

10 comprehensive automated tests covering Phase 3B Section 13 scenarios:

| Test # | Scenario Verified | Outcome |
|---|---|---|
| 1 | Unauthorized attacker cannot create invitations (`403`) or send caregiver test alerts (`403`) | PASS |
| 2 | Verified owner caregiver test alert targets active `device_caregivers` push tokens only with `is_test = true`, `[TEST ALERT]`, and `escalationSuppressed = true` | PASS |
| 3 | Caregiver marked `revoked` in `device_caregivers` receives zero newly dispatched alerts even if stale legacy `trusted_contacts` row remains | PASS |
| 4 | Wrong-account verified email rejection (`403 EMAIL_MISMATCH`) on `accept-caregiver-invitation` | PASS |
| 5 | `useDeviceStore` never hardcodes stale telemetry (`>90s` or `null`) as `isOnline: true`, cleanly separates `My Devices` vs `Shared Devices`, prunes revoked shared devices, and switches active views non-destructively | PASS |
| 6 | `useAppStore.signOut()` deactivates only current phone's `push_token` via `deactivate_user_push_token`, clears shared session devices, and preserves local BLE state | PASS |
| 7 | `EmergencyContactService.getEmergencyHistory()` removes owner-only query lock and maps `respondingActorName` + `acknowledgements` timeline | PASS |
| 8 | Network failure returns honest `false` without optimistic success; `CaregiverInvitationService` persists/recovers pending invitation tokens across restarts | PASS |
| 9 | `EmergencyPushService.getPushReadinessSummary()` reports true token absence rather than synthetic readiness | PASS |
| 10 | Migration 16 (`16_phase3b_family_safety_network.sql`), rollback script, and `rls_security.pgtap.sql` (`SELECT plan(55);`) structural integrity | PASS |

---

## 2. Database (`pgTAP`) Assertions Added (`supabase/tests/rls_security.pgtap.sql`, Assertions 48–55)

- **Assertion 48:** `emergency_acknowledgements` table present with strict schema/RLS.
- **Assertion 49:** `device_caregivers_not_self_check` rejects adding `owner_user_id` as `caregiver_user_id` (`23514`).
- **Assertion 50:** Accepted caregiver sees shared device via `get_my_shared_devices()` without Bluetooth pairing.
- **Assertion 51:** Caregiver cannot invoke owner-only `get_device_family_overview()` (`P0001`).
- **Assertion 52:** Caregiver responder can record synchronized `'responding'` acknowledgement returning `physical_alarm_silenced: false`.
- **Assertion 53:** Caregiver cannot invoke `'resolved'` or `'cancelled'` via `acknowledge_emergency_synchronized` (`P0001`).
- **Assertion 54:** `deactivate_user_push_token` deactivates calling phone's token in `notification_devices`.
- **Assertion 55:** Deactivating caregiver phone token leaves owner phone push token active (`is_active = true`).

*(Live PostgreSQL execution of `pgTAP` assertions 48–55 and `tests/integration/backendSecurity.integration.mjs` Phase 3B checks requires Docker/Supabase CLI in GitHub Actions CI and is pending approved Phase 3B CI push.)*
