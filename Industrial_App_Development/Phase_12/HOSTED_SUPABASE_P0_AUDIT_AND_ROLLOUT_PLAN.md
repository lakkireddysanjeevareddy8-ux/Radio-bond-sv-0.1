# WSG-01 Hosted Supabase P0 Audit & Rollout Plan

**Baseline Branch:** `phase-12-intelligent-washroom-calibration` (`5441bae2f3532b7c56be6afffb3ec3067613450d`)  
**Hosted Production Project:** `xobasrolmpmvrnjcikcq` (`https://xobasrolmpmvrnjcikcq.supabase.co`, `ap-southeast-2`, Postgres `17.12.0.002`)  
**Production Changes Applied:** **NONE** (Stopped for explicit owner approval)

## 1. Verified Root Cause of `"Requested function was not found"`
1. **UI / Service Call:** Clicking **Send Invite** in `ContactsScreen.tsx` / `ManageTrustedContactsScreen.tsx` calls `CaregiverInvitationService.ts:73` (`supabase.functions.invoke('create-caregiver-invitation', ...)`).
2. **APK Supabase Configuration:** Both Build 8 and Build 9 APKs point to `https://xobasrolmpmvrnjcikcq.supabase.co` (`backend-security-ci.yml`).
3. **Hosted Edge Function Gap:** `supabase functions list --project-ref xobasrolmpmvrnjcikcq` and live HTTP probes confirmed **only 1 function** (`emergency-push-dispatch`, version `1`, `5,008` bytes — an older version than the `17,087`-byte Phase 12 file) is deployed. All **10** remaining repository functions return `HTTP 404 {"code":"NOT_FOUND","message":"Requested function was not found"}`:
   - `create-caregiver-invitation`
   - `resend-caregiver-invitation`
   - `accept-caregiver-invitation`
   - `revoke-caregiver-access`
   - `send-caregiver-test-alert`
   - `process-email-outbox`
   - `resend-webhook`
   - `device-emergency-ingress`
   - `escalate-emergency`
   - `process-emergency-escalation`

## 2. Hosted Database Schema & Migration Audit
- **CLI Direct DB Connection:** `supabase migration list --project-ref xobasrolmpmvrnjcikcq` failed with `LegacyDbConnectError` (direct `db.xobasrolmpmvrnjcikcq.supabase.co` requires the Postgres password or IPv4 Supavisor `--db-url`).
- **Read-Only PostgREST Schema Probe:**
  - **Present:** `devices`, `emergencies`, `device_push_tokens`
  - **Missing (`PGRST205`):** `trusted_contacts`, `emergency_events`, `device_caregivers`, `device_caregiver_invitations`, `email_outbox`, `email_delivery_events`, `emergency_notification_outbox`, `notification_deliveries`, `notification_devices`, `device_secrets`, `device_health_history`, `firmware_releases`, `manufacturing_device_registry`
  - **Conclusion:** Migrations `01` through `22` (`docs/migrations/01_*.sql` .. `22_*.sql`) have **not** been applied to `xobasrolmpmvrnjcikcq`.

## 3. Missing Edge Function Secrets
`supabase secrets list --project-ref xobasrolmpmvrnjcikcq` shows only the 7 default `SUPABASE_*` secrets. Missing custom secrets:
- `EMAIL_TOKEN_ENCRYPTION_KEY` (32-byte base64)
- `RESEND_API_KEY`
- `RESEND_FROM_EMAIL`
- `RESEND_WEBHOOK_SECRET`
- `OUTBOX_WORKER_SECRET`
- Optional: `RESEND_REPLY_TO_EMAIL`, `WSG_INVITE_DEEP_LINK_BASE` (defaults to `wsg01://invite`)

## 4. Production Backup Status
- **Deployed Function Backed Up:** Downloaded `emergency-push-dispatch` (`5,008` bytes, SHA-256 `CF09DF3FE55017EA99A32B2D14BC74A9A7A715027201111E31F676A13F6D44C3`) to conversation scratch `prod_backup/supabase/functions/emergency-push-dispatch/`.
- **Database Backup Prerequisite:** Run `pg_dump` / `supabase db dump` using the IPv4 Supavisor Session Pooler `--db-url` (from Supabase Dashboard → Connect) before applying any migrations:
```powershell
supabase db dump --db-url "postgresql://postgres.xobasrolmpmvrnjcikcq:<DB_PASSWORD>@aws-0-ap-southeast-2.pooler.supabase.com:5432/postgres" -f prod_backup_2026-12-23.sql
```

## 5. Staging Validation & Rollback Plan
1. **Staging Project:** `nygtmrtanrdczvaponvf` (`eu-west-1`, `ACTIVE_HEALTHY`) or local `supabase start` in CI (`backend-security-ci.yml` already passes Migrations `01–22`, `96` pgTAP assertions, and HTTP integration tests).
2. **Staging Commands:**
   - Apply `docs/migrations/01_*.sql` .. `22_*.sql` (excluding `*_rollback.sql`) via `psql "$STAGING_DB_URL" -v ON_ERROR_STOP=1 -f <file>`.
   - Set the 5 custom secrets via `supabase secrets set --project-ref <STAGING_REF> ...`.
   - Deploy all 11 Edge Functions via `supabase functions deploy <fn> --project-ref <STAGING_REF>`.
   - Run E2E smoke test: owner `create-caregiver-invitation` -> Resend delivery -> caregiver `accept-caregiver-invitation` -> `device_caregivers` row verified -> `device-emergency-ingress` -> `emergency-push-dispatch` -> `device_push_tokens` delivery.
3. **Production Deployment Commands (DO NOT RUN WITHOUT EXPLICIT APPROVAL):**
   - Back up prod DB (`supabase db dump --db-url ...`).
   - Apply Migrations `01–22` in order with `ON_ERROR_STOP=1`.
   - Set secrets (`supabase secrets set --project-ref xobasrolmpmvrnjcikcq ...`).
   - Deploy all 11 Edge Functions (`supabase functions deploy <fn> --project-ref xobasrolmpmvrnjcikcq`; note `device-emergency-ingress` & `resend-webhook` & `process-email-outbox` & `process-emergency-escalation` use `--no-verify-jwt` because they enforce their own device-token / Svix / worker-secret authentication).
4. **Rollback Plan:**
   - Re-deploy backed-up `emergency-push-dispatch` (`CF09DF3FE...`) and delete newly added functions (`supabase functions delete <slug> --project-ref xobasrolmpmvrnjcikcq`).
   - Restore pre-migration database dump (`prod_backup_2026-12-23.sql`) or run `docs/migrations/22_*_rollback.sql` down to `14_*_rollback.sql` in reverse order.
