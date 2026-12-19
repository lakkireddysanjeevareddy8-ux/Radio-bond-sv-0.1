# WSG-01 Phase 5 — Unforgeable Lifecycle Guard Security Report

**Migration:** `docs/migrations/18_phase5_connectivity_and_guard_hardening.sql`  
**Rollback Script:** `docs/migrations/18_phase5_connectivity_and_guard_hardening_rollback.sql`  
**Verification Suite:** `supabase/tests/rls_security.pgtap.sql` (Assertions 71–78 of 78) + `tests/integration/backendSecurity.integration.mjs`

---

## 1. Security Gap Closed

In Phase 4, `guard_emergency_events_caregiver_update()` trusted a PostgreSQL session GUC (`current_setting('wsg.allow_lifecycle_transition', true) = 'on'`). Any caller holding a valid `authenticated` session within a transaction could execute `SELECT set_config('wsg.allow_lifecycle_transition', 'on', true)` before issuing an `UPDATE` on `public.emergency_events` (e.g., over an RPC or transaction block). Although `owner_user_id` tampering was blocked separately, the GUC itself remained a caller-controllable privilege flag.

---

## 2. Cryptographically Unforgeable Server Grant Architecture

Migration 18 removes all reliance on `wsg.allow_lifecycle_transition`:

1. **Private Internal Schema & Table:**
   - Creates schema `wsg_internal` with `REVOKE ALL ON SCHEMA wsg_internal FROM PUBLIC, anon, authenticated;`.
   - Creates `wsg_internal.authorized_lifecycle_updates (txid BIGINT NOT NULL, event_id UUID NOT NULL, granted_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (txid, event_id))` with `REVOKE ALL ... FROM PUBLIC, anon, authenticated;` and `GRANT ALL ... TO service_role;`.
2. **Scoped Grant Minting & Immediate Burn:**
   - Only `SECURITY DEFINER` server functions (`transition_emergency_lifecycle`, `acknowledge_emergency_synchronized`, `ingest_emergency_atomic`) with `SET search_path = public, wsg_internal` insert `(txid_current(), event_id, '<rpc_name>')` right before updating `public.emergency_events`, and immediately `DELETE` that grant row after the `UPDATE`.
3. **Hardened Trigger Enforcement (`guard_emergency_events_caregiver_update`):**
   - Ignores `wsg.allow_lifecycle_transition` completely.
   - Blocks non-owners (`NOT v_is_owner`) from altering `owner_user_id`, `device_id`, `is_test`, `source`, or `external_event_id` (`SQLSTATE 42501`).
   - Blocks non-owners from touching test events (`OLD.is_test = true OR OLD.source = 'test'`).
   - If a valid grant row exists in `wsg_internal.authorized_lifecycle_updates` for `(txid_current(), NEW.id)`, restricts caregivers strictly to `status IN ('acknowledged', 'responding')` and `lifecycle_state IN ('ACKNOWLEDGED', 'RESPONDING')`.
   - Without an internal grant row, direct caregiver updates are blocked from changing `status` to anything other than `'acknowledged'` OR changing `lifecycle_state` at all (`SQLSTATE 42501`).

---

## 3. Schema Normalization for Connectivity Telemetry

Fresh installations starting at `03_device_health.sql` skipped `05_device_health_heartbeat.sql` (`CREATE TABLE IF NOT EXISTS device_health`), leaving `mic_level` and `speaker_status` absent unless added via `ALTER TABLE`. Migration 18 idempotently ensures `radar_status`, `wifi_status`, `ble_status`, `mic_level`, and `speaker_status` exist on `public.device_health` before defining `public.get_device_connectivity_snapshot(p_device_id TEXT)`.

---

## 4. Database & Live HTTP Verification (CI Run `50456843297`)

- **Assertions 71–78 in `supabase/tests/rls_security.pgtap.sql`:**
  - **71:** Active caregiver (`33333333-...`) cannot directly update `status = 'responding', lifecycle_state = 'RESPONDING'` without authorized RPC (`42501`).
  - **72:** Setting `wsg.allow_lifecycle_transition = 'on'` does NOT permit caregiver `lifecycle_state = 'RESPONDING'` (`42501`).
  - **73:** Setting `wsg.allow_lifecycle_transition = 'on'` does NOT permit caregiver `status = 'resolved', lifecycle_state = 'RESOLVED'` (`42501`).
  - **74:** `authenticated` caller cannot insert into `wsg_internal.authorized_lifecycle_updates` (`42501`).
  - **75:** Unchanged-row verification confirms `owner_user_id:status:lifecycle_state` remains `11111111-1111-4111-8111-111111111111:active:AWAITING_ACKNOWLEDGEMENT`.
  - **76:** Active device caregiver (`66666666-...`) inspecting `get_device_connectivity_snapshot('WSG-PGTAP-2C')` before any heartbeat receives `cloud_state = 'unknown'` and `can_provision = false`.
  - **77:** After live `device_health` insertion, caregiver (`66666666-...`) sees `cloud_state = 'connected'` and transitions lifecycle cleanly to `'RESPONDING'` strictly via `acknowledge_emergency_synchronized`.
  - **78:** Unrelated `Owner B` (`22222222-...`) is rejected (`42501`) by `get_device_connectivity_snapshot('WSG-PGTAP-2C')`.
- **Authenticated HTTP REST Check (`tests/integration/backendSecurity.integration.mjs`):**
  - Verifies active caregiver REST `PATCH` attempting `lifecycle_state: 'RESPONDING'` (without editing `owner_user_id`) fails at PostgREST against the live local Supabase runtime.
- **Rollback Parity:** Verified in CI Step 7 (`18_rb` -> `17_rb` -> `16_rb` -> `15_rb` -> `14_rb` -> reapply `14`..`18`).
