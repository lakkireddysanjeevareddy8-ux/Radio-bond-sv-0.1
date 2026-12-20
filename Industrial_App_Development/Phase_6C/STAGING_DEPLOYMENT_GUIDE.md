# WSG-01 Isolated Staging Environment Deployment Guide

**Phase:** 6C — Live Emergency Notification Integration  
**Migrations Covered:** Base Bootstrap + `docs/migrations/01` through `19`  
**Production Safety Policy:** Strictly separated from any production Supabase project; never execute against production credentials without explicit change-control approval.

---

## 1. Environment Separation Checklist

Before deploying staging infrastructure:
1. Provision a **dedicated Supabase Staging Project** (distinct project ref, URL, anon key, service role key, and JWT secret).
2. Keep production `.env` variables completely isolated.
3. For internal NIDHI-PRAYAS demonstration builds, supply only the staging `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` at Gradle/Expo bundle time.

---

## 2. Database Schema & Migration Sequence (`01`–`19`)

Apply the canonical schema in strict order against the isolated staging PostgreSQL database:

1. `supabase/migrations/20260101000000_base_schema_bootstrap.sql` (only on a fresh empty DB)
2. `docs/migrations/01_*.sql` through `docs/migrations/18_phase5_connectivity_and_guard_hardening.sql`
3. `docs/migrations/19_phase6c_escalation_cron_and_readiness.sql`

### Migration 19 Additions
- `public.get_staging_scheduler_status()`: `SECURITY DEFINER` operational status check (`REVOKE ALL FROM PUBLIC, anon, authenticated; GRANT EXECUTE TO service_role;`) reporting `pg_cron` / `pg_net` extension presence, `wsg-process-emergency-escalation` job registration, active escalations, halted-acknowledged count, and queued outbox jobs—without exposing worker secrets or URLs.
- Conditional `cron.schedule('wsg-process-emergency-escalation', '* * * * *', ...)`: activates automatically when `pg_cron`, `pg_net`, `app.settings.outbox_worker_secret`, and either `app.settings.escalation_worker_url` or `app.settings.supabase_functions_url` are set in Postgres.

---

## 3. Edge Functions & Required Staging Secrets

Deploy all Phase 2A–6C Edge Functions to the staging Supabase project:
- `device-emergency-ingress`
- `emergency-push-dispatch`
- `escalate-emergency`
- `process-emergency-escalation`
- `create-caregiver-invitation`
- `accept-caregiver-invitation`
- `resend-caregiver-invitation`
- `revoke-caregiver-access`
- `resend-webhook`
- `process-email-outbox`
- `send-caregiver-test-alert`

Configure required Edge Function secrets cleanly via `supabase secrets set --project-ref <STAGING_REF>`:
- `OUTBOX_WORKER_SECRET` — long random bearer secret used by `pg_cron` (`x-outbox-secret`) to authenticate `process-emergency-escalation` and `process-email-outbox`.
- `EMAIL_TOKEN_ENCRYPTION_KEY` — 32-byte base64 AES-GCM key for encrypted queued invitation tokens.
- `RESEND_WEBHOOK_SECRET` — Svix webhook verification secret (`whsec_...`).
- `RESEND_API_KEY` & `RESEND_FROM_EMAIL` — **Optional for mail-free staging demonstration**; only configure once a verified DNS domain (`SPF`/`DKIM`/`DMARC`) is ready.

---

## 4. Configuring `pg_cron` Escalation Scheduling on Staging

Run on the staging database as `postgres` (never commit actual secret values to Git):

```sql
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

ALTER DATABASE postgres SET app.settings.supabase_functions_url = 'https://<STAGING_PROJECT_REF>.supabase.co/functions/v1';
ALTER DATABASE postgres SET app.settings.outbox_worker_secret = '<RANDOM_32BYTE_WORKER_SECRET>';
```

Re-run the DO block in `docs/migrations/19_phase6c_escalation_cron_and_readiness.sql` (or apply Migration 19 after setting the parameters), then verify as `service_role`:

```sql
SELECT public.get_staging_scheduler_status();
```

Confirm `"escalation_cron_registered": true`.

---

## 5. Creating Isolated Staging Owner & Caregiver Accounts

1. Create two distinct verified users in Supabase Auth (for example, `owner-demo@wsg-staging.example` and `caregiver-demo@wsg-staging.example`).
2. Pair/claim the demonstration WSG-01 unit under the **Owner** account (`upsert_device_secret` / BLE claim flow) so `device_secrets` stores only the SHA-256 token hash.
3. Have the Owner invite the Caregiver via `create-caregiver-invitation` (`role: 'responder'`).
4. On the second phone, sign into the **Caregiver** account and accept via `accept-caregiver-invitation` (either email deep link `wsg01://invite?...` once Resend domain is verified, or direct `invitationId` acceptance in staging/QA).
5. Verify both accounts hold active `ExponentPushToken[...]` registrations before physical lock-screen demonstration testing.
