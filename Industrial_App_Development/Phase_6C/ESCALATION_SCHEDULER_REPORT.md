# WSG-01 Server-Side Escalation Scheduler & Lifecycle Report

**Phase:** 6C — Live Emergency Notification Integration  
**CI Qualification Run (Backend & DB):** Run `50603934152` (`ec44b65d63aad18a1f53908ccf765052b0c08513`)  
**Migration:** `docs/migrations/19_phase6c_escalation_cron_and_readiness.sql` (`_rollback.sql` verified in CI)

---

## 1. Escalation Scheduler Architecture (`pg_cron` + Edge Worker)

Server-side emergency escalation runs independently of whether the gadget owner's mobile app is foregrounded, minimized, offline, or terminated:

1. **Atomic Creation at Ingress (`ingest_emergency_atomic`, Migration 17):**
   - Persists `emergency_events` (`PERSISTED` / `NOTIFICATION_QUEUED`).
   - Enqueues `emergency_notification_outbox` rows for active owners and authorized caregivers.
   - Inserts a deadline row in `emergency_escalations` (`status = 'scheduled'` for real alerts; `status = 'isolated_test'` when `is_test = true`; `status = 'disabled'` when owner disabled automatic escalation).
2. **Unattended Periodic Scheduler (Migration 19):**
   - Checks `pg_cron` and `pg_net` extension presence alongside staging Postgres parameters `app.settings.outbox_worker_secret` and `app.settings.escalation_worker_url` (or `app.settings.supabase_functions_url`).
   - Registers cron job `wsg-process-emergency-escalation` on schedule `* * * * *` sending `POST` with `x-outbox-secret`.
   - When `pg_cron`/`pg_net` are omitted on minimal local Docker/CI stacks, the migration completes safely without hiding failures and CI invokes `process-emergency-escalation` directly over HTTPS.
3. **Operational Readiness Inspection (`get_staging_scheduler_status`):**
   - Added in Migration 19 (`SECURITY DEFINER`, `SET search_path = public`).
   - `REVOKE ALL ON FUNCTION public.get_staging_scheduler_status() FROM PUBLIC, anon, authenticated; GRANT EXECUTE TO service_role;`
   - Confirmed blocked (`SQLSTATE 42501`) for authenticated users in pgTAP Assertion 79 and real API integration testing (`ownerB.client.rpc`).

---

## 2. Qualified Escalation Behaviors (Real PostgreSQL + Deno Edge Runtime)

Verified in CI run `50603934152`:
- **Unauthorized Invocation Blocked (`401`):** `process-emergency-escalation` rejects calls missing valid `x-outbox-secret` or `service_role` bearer authorization.
- **Unattended Escalation Claim:** Backdating `emergency_escalations.next_escalation_at` causes `claim_due_emergency_escalations` + `process-emergency-escalation` to claim the overdue incident (`summary.escalationsClaimed >= 1`) without requiring any open React Native client.
- **Escalation Halt on Caregiver Acknowledgement (pgTAP Assertion 80 + HTTP Integration):** Calling `acknowledge_emergency_synchronized` atomically marks `emergency_escalations.status = 'halted_acknowledged'`, preventing subsequent `claim_due_emergency_escalations` runs from re-escalating the acknowledged incident (`0` claimed rows returned).
- **Test Emergency Isolation:** `is_test = true` events remain classified as `'isolated_test'` so simulated demonstrations cannot wake real third-party escalation cascades.
- **Delivery Receipt vs Receipt Distinction:** `process-emergency-escalation` tracks `queued`, `provider_accepted`, `retrying`, `delivery_receipt_ok`, `invalid_token`, and `dead_lettered` separately from user acknowledgement or physical alarm resolution.
