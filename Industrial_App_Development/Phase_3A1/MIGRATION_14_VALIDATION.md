# Phase 3A.1 — Migration 14 & 15 Validation Report

**Live Execution Status:** **BLOCKED Locally (PostgreSQL / Docker unavailable)** — Complete SQL, upgrade, and rollback audit performed across `docs/supabase_schema.sql`, `20260101000000_base_schema_bootstrap.sql`, and `docs/migrations/01..15`.

---

## 1. Migration Sequence Reconciled Safely (`01..13 -> 14 -> 15`)

Earlier parallel Phase 2C and Phase 3A branches both used filename prefix `14_`. On `phase-3a1-integrated-qualification`, numbering is now cleanly linear without modifying applied migrations `01..13` or `14_phase3a_*`:

1. `supabase/migrations/20260101000000_base_schema_bootstrap.sql` (documents the 4 Dashboard-era prerequisite columns/types on raw `docs/supabase_schema.sql` needed before `10_harden_rls_security.sql`).
2. `docs/migrations/01_trusted_contacts.sql` through `13_phase2b_security_and_family_sharing_prep.sql` (preserved untouched).
3. `docs/migrations/14_phase3a_email_outbox_and_caregiver_invites.sql` (+ `_rollback.sql`): Creates `email_outbox`, `email_webhook_events`, `email_rate_limits`, extends `device_caregiver_invitations`, adds `claim_email_outbox_jobs`, `apply_resend_webhook_event`, `get_owner_device_invitations`.
4. **`docs/migrations/15_phase3a1_integrated_qualification.sql`** (+ `_rollback.sql`):
   - Integrates Phase 2C (`is_device_caregiver()` strict `contact_user_id IS NOT NULL`, `ingest_emergency_atomic()` single-transaction persistence + strict backward uptime wrap).
   - Hardens `email_outbox` (`cancelled` state, `ambiguous_timeout_at`, `cancelled_at`, DB-enforced `email_outbox_no_plaintext_token_check` rejecting non-`aesgcm:` payloads).
   - Adds `email_webhook_events.applied` + partial index `idx_email_webhook_unapplied`.
   - Adds 4 atomic invitation RPCs, `claim_email_outbox_jobs_v2`, updated `apply_resend_webhook_event` (buffering pre-commit webhooks), and `store_outbox_provider_accepted` (atomic replay).
   - Registers safe conditional `pg_cron` schedule block (skipped without failing if `pg_cron`/`pg_net` absent locally).

---

## 2. Upgrade & Rollback Paths Prepared for CI / Local Verification

In `.github/workflows/backend-security-ci.yml`:
1. Fresh install via `20260101000000_base_schema_bootstrap.sql` + sequential `docs/migrations/01..15` (`ON_ERROR_STOP=1`).
2. Execution of all **44 `pgTAP` assertions** checking triggers, grants, `SECURITY DEFINER` revocations (`REVOKE ALL ... FROM PUBLIC, anon, authenticated`), and RLS policies.
3. Rollback parity test: `15_rollback.sql` -> `14_rollback.sql` -> `14.sql` -> `15.sql` (verifies forward/reverse/forward idempotency without orphaned breaking constraints).
