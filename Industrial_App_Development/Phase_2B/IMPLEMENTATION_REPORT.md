# WSG-01 Phase 2B Implementation Report

**Status:** **Implementation Complete — Real Database & Edge Runtime Validation Blocked Locally**  
**Branch:** `phase-2b-backend-validation` (branched cleanly from local Phase 2A checkpoint `5a8b24c`)  
**Safety Declaration:** Production database untouched. Production Edge Functions undeployed. ESP32 firmware (`WSG01_NimBLE_Connection_Test.ino`), PCB, enclosure, and UI appearance untouched.

---

## 1. Objective & Qualification Gate

Per Section 11 mandatory acceptance criteria, WSG-01 cannot substitute simulated Jest tests for live PostgreSQL and Deno runtime verification. Because `docker`, `psql`/`pg_ctl`, `deno`, and `pg_prove` are unavailable on this workstation, Phase 2B delivers the full corrective migration (`13`), real pgTAP SQL security tests, live API & Edge Function integration harnesses, invitation fail-closed fixes, and GitHub Actions CI pipeline, while explicitly marking live PostgreSQL/Edge runtime execution **BLOCKED** until those prerequisites run in Docker/CI.

---

## 2. Engineering Additions & Hardening Delivered

1. **Corrective Migration `13_phase2b_security_and_family_sharing_prep.sql` (+ Rollback)**
   - Guarantees fresh-install bootstrap columns on `public.devices` (`owner_user_id`, `room`, `updated_at`).
   - Closes invitation/caregiver column-tampering & replay holes via `BEFORE UPDATE` immutability triggers (`trg_guard_devices_owner_update`, `trg_guard_emergency_events_caregiver_update`, `trg_guard_emergencies_caregiver_update`, `trg_guard_trusted_contacts_invitee_update`, `trg_guard_contact_invitations_invitee_update`).
   - Enforces single-use, unexpired `pending` state on `contact_invitations`, blocks self-re-enrollment in `trusted_contact_users`, and adds atomic `accept_contact_invitation_atomic(UUID)` and `rotate_device_secret(TEXT, TEXT)` RPCs.
   - Audits and locks down `SECURITY DEFINER` execution (`REVOKE ALL FROM PUBLIC, anon` + `SET search_path = public`).
   - Fixes `device_push_tokens` RLS `user_id::text = auth.uid()::text` to handle both `TEXT` and `UUID` column histories.
   - Creates Phase 3 unified device-scoped tables (`device_caregivers`, `device_caregiver_invitations`) and durable `emergency_notification_outbox`.
2. **Ingress & Dispatch Hardening**
   - `supabase/functions/device-emergency-ingress/index.ts`: Handles ESP32 firmware reboot monotonic timer reset collisions so post-reboot emergencies are disambiguated rather than suppressed as old duplicates; enqueues failed push deliveries into `emergency_notification_outbox` without rolling back emergency persistence; notifies active `device_caregivers`.
   - `supabase/functions/emergency-push-dispatch/index.ts`: Includes verified active `device_caregivers`.
3. **Fail-Closed Invitation & Caregiver Fixes**
   - `app/src/services/EmergencyContactService.ts`: Rolls back `emergency_contacts` on invitation creation failure; rejects expired/used invites; checks both `contact_invitations` and `trusted_contact_users` failures instead of returning false `success: true`.
   - `app/src/store/useTrustedContactStore.ts`: Requires authenticated `user.id`, propagates DB insert/delete/accept errors cleanly, never adds fake local state on failed insert.
   - `app/src/screens/SignInScreen.tsx`: Limits caregiver auto-link to `status = 'pending'` and checks error results.
4. **Real Runtime Validation & CI Infrastructure**
   - `supabase/config.toml` & `supabase/migrations/20260101000000_base_schema_bootstrap.sql`
   - `supabase/tests/rls_security.pgtap.sql` (28-assertion pgTAP suite)
   - `supabase/functions/device-emergency-ingress/index.test.ts` (Deno test)
   - `tests/integration/backendSecurity.integration.mjs` (live Supabase HTTP & GoTrue suite; fails closed with exit code `2` `[BLOCKED]` when unconfigured)
   - `.github/workflows/backend-security-ci.yml`

---

## 3. Git Checkpoint & Changed Files

- Checkpoint commit on `phase-2a-backend-security`: `5a8b24c`
- Active branch: `phase-2b-backend-validation`
- Modified files: `app/src/screens/SignInScreen.tsx`, `app/src/services/EmergencyContactService.ts`, `app/src/store/useTrustedContactStore.ts`, `supabase/functions/device-emergency-ingress/index.ts`, `supabase/functions/emergency-push-dispatch/index.ts`.
- Added files: `docs/migrations/13_phase2b_security_and_family_sharing_prep.sql`, `docs/migrations/13_phase2b_security_and_family_sharing_prep_rollback.sql`, `supabase/config.toml`, `supabase/migrations/20260101000000_base_schema_bootstrap.sql`, `supabase/tests/rls_security.pgtap.sql`, `supabase/functions/device-emergency-ingress/index.test.ts`, `tests/integration/backendSecurity.integration.mjs`, `.github/workflows/backend-security-ci.yml`, `app/src/services/__tests__/phase2bSecurityHardening.test.ts`, and `Industrial_App_Development/Phase_2B/*.md` (13 reports).
