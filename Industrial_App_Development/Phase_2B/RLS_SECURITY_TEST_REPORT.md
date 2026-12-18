# WSG-01 Phase 2B RLS Security Test Report

**Live PostgreSQL Execution Status:** **BLOCKED Locally** (`docker` / `psql` / `pg_prove` missing).  
**pgTAP Test Suite:** `supabase/tests/rls_security.pgtap.sql` (`28` assertions).  
**API Test Script:** `tests/integration/backendSecurity.integration.mjs`.

---

## 1. Real Roles & Attack Vectors Tested in pgTAP + Integration Harness

| Role Tested | Expected / Enforced PostgreSQL Behavior | pgTAP / API Coverage |
| :--- | :--- | :--- |
| `anon` | Rejected (`42501`) on `devices`, `device_secrets`, and security RPCs (`NOT has_function_privilege`). | `rls_security.pgtap.sql` + `backendSecurity.integration.mjs` |
| **Owner B** (cross-tenant) | Zero rows on Owner A's `devices`, `WSG-PGTAP-UNCLAIMED`, `telemetry`, `emergency_events`; blocked (`P0001`/`42501`) on `get_owner_device_secret`, `transfer_device_ownership`, and `device_push_tokens` injection for Owner A's device. | `rls_security.pgtap.sql` + `backendSecurity.integration.mjs` |
| **Unrelated Authenticated User** | Rejected (`42501` / zero rows / `403` in Edge Functions) on all owned/shared tables and RPCs. | `rls_security.pgtap.sql` |
| **Authorized Active Caregiver** | Can `SELECT` non-test `emergency_events` and `UPDATE` strictly to `status = 'acknowledged'`; **blocked** (`42501`) from `is_test = true`, `cancelled`/`resolved`, changing `owner_user_id`/`device_id` (`trg_guard_emergency_events_caregiver_update`), or reading `device_secrets` (`P0001`). | `rls_security.pgtap.sql` + `backendSecurity.integration.mjs` |
| **Pending Caregiver** | Sees `0` emergencies prior to accepting invitation; cannot link expired/used invite (`accept_contact_invitation_atomic`). | `rls_security.pgtap.sql` + `backendSecurity.integration.mjs` |
| **Revoked Caregiver** | Immediately sees `0` emergencies when `is_enabled = false` or `status = 'revoked'`; blocked (`42501`) from self-re-inserting into `trusted_contact_users`. | `rls_security.pgtap.sql` + `backendSecurity.integration.mjs` |
| **Column / Ownership Tampering** | Authenticated client `UPDATE devices SET owner_user_id = ...` rejected (`42501`) outside `transfer_device_ownership` / `upsert_device_secret` (`trg_guard_devices_owner_update`). Invitees blocked from altering `device_id`/`owner_user_id`/`expires_at`/`invite_token`. | `rls_security.pgtap.sql` |
| **Owner After Transfer & Rotation** | Old owner immediately receives `FORBIDDEN` (`P0001`) on `get_owner_device_secret` post-transfer; rotated secret immediately supersedes old token (`rotate_device_secret`). | `rls_security.pgtap.sql` + `backendSecurity.integration.mjs` |
