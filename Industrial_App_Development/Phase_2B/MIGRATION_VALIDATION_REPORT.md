# WSG-01 Phase 2B Migration Validation Report

**Execution Status:** Static & Schema Audit Complete; **Live PostgreSQL Migration Execution BLOCKED Locally** (no local PostgreSQL/Docker).

---

## 1. Critical Discoveries From Auditing `docs/supabase_schema.sql` & Migrations `01`–`12`

1. **Latent Fresh-Install Defect Found (`devices.owner_user_id`, `devices.room`, `devices.updated_at`)**:
   - `docs/supabase_schema.sql` lines 16–23 defined `public.devices` with only `(id, name, device_name, firmware_version, last_seen, created_at)`.
   - None of `docs/migrations/01`–`11` ran `ALTER TABLE public.devices ADD COLUMN IF NOT EXISTS owner_user_id`, yet `10_harden_rls_security.sql` lines 16–32 and `12_phase2a_security_and_ingress.sql` directly queried/updated `owner_user_id`, `room`, and `updated_at`. Running `01`–`11` on a brand-new empty DB starting from raw `supabase_schema.sql` fails in `10_harden_rls_security.sql`.
   - **Remediation (Without Modifying `01`–`11`):** Created `supabase/migrations/20260101000000_base_schema_bootstrap.sql` for CI/fresh installs and added idempotent `ALTER TABLE public.devices ADD COLUMN IF NOT EXISTS owner_user_id ... room ... updated_at` in Migration `13`.
2. **`device_push_tokens.user_id` Type Drift (`TEXT` vs `UUID`)**:
   - `supabase_schema.sql:150` defined `user_id TEXT`, whereas `10_harden_rls_security.sql:113` wrote `user_id = auth.uid()` (`UUID`) — an operator mismatch in strict Postgres unless `user_id` was altered to `UUID` manually or compared as `user_id::text = auth.uid()::text`.
   - **Remediation:** Migration `13` uses `user_id::text = auth.uid()::text` so RLS works identically on both `TEXT` and `UUID` histories.
3. **SECURITY DEFINER Privilege & Search-Path Audit**:
   - Migration `08` created `is_device_caregiver(TEXT)` as `SECURITY DEFINER` without `SET search_path` or `REVOKE FROM PUBLIC, anon`.
   - Migration `12` added `SET search_path = public` to `is_device_caregiver`, `upsert_device_secret`, `get_owner_device_secrets`, `get_owner_device_secret`, and `transfer_device_ownership`, and revoked `PUBLIC/anon` on secret RPCs.
   - Migration `13` explicitly revokes `PUBLIC, anon` execution from `is_device_caregiver(TEXT)`, `transfer_device_ownership(TEXT, TEXT)`, `rotate_device_secret(TEXT, TEXT)`, `accept_contact_invitation_atomic(UUID)`, and all 5 trigger functions (`guard_*`), granting `EXECUTE` strictly to `authenticated, service_role` (or trigger invocation only).

---

## 2. Migration 13 Coverage Checklist (`13_phase2b_security_and_family_sharing_prep.sql`)

| Element | Verified Property | Status |
| :--- | :--- | :--- |
| Foreign Keys & Constraints | `device_caregivers`, `device_caregiver_invitations`, `emergency_notification_outbox` cascade/restrict cleanly; status & role `CHECK` constraints enforced | Verified statically; live Postgres apply pending Docker |
| Unique Indexes | `UNIQUE(device_id, caregiver_user_id)`, `UNIQUE(emergency_event_id, recipient_user_id, push_token)`, `idx_devices_owner_user` | Verified statically |
| Triggers | 5 `BEFORE UPDATE` immutability triggers preventing column/ownership tampering | Verified statically; assertions ready in `rls_security.pgtap.sql` |
| Backfill / Data Preservation | Active `trusted_contacts` copied to `device_caregivers` (`ON CONFLICT DO NOTHING`); zero rows deleted | Verified statically |
| Rollback Script | `13_phase2b_security_and_family_sharing_prep_rollback.sql` drops Migration 13 triggers/functions/staging tables transactionally without disturbing Phase 2A (`12`) or incident history | Verified statically |
