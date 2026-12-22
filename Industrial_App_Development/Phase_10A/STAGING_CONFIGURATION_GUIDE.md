# Phase 10A — Isolated Supabase Staging Configuration Guide

> **Policy Gate:** No external staging Supabase project was created or modified without explicit owner approval.

## Exact Staging Deployment Steps
1. **Create Dedicated Staging Project:** Provision a separate Supabase project (never reuse production project `xobasrolmpmvrnjcikcq`).
2. **Apply Canonical Migrations (`01`–`21`):**
   - Run `supabase db push` or apply `supabase/migrations/20260101000000_base_schema_bootstrap.sql` followed by `docs/migrations/01_*.sql` through `21_phase8_device_health_history.sql` in numeric order.
3. **Configure Staging Edge Function Secrets:**
   - `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
   - `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `RESEND_FROM_EMAIL` (once domain is verified)
   - `EXPO_ACCESS_TOKEN` / Firebase FCM v1 credentials in EAS
4. **Deploy Edge Functions:**
   - Deploy all 11 functions under `supabase/functions/` (`device-emergency-ingress`, `emergency-push-dispatch`, `escalate-emergency`, `process-emergency-escalation`, `create-caregiver-invitation`, `resend-caregiver-invitation`, `accept-caregiver-invitation`, `revoke-caregiver-access`, `process-email-outbox`, `resend-webhook`, `send-caregiver-test-alert`).
5. **Verify Escalation Scheduler (`19_phase6c_escalation_cron_and_readiness.sql`):**
   - Confirm `pg_cron` / scheduled worker triggers `process-emergency-escalation` and `process-email-outbox`.
6. **Point Internal Staging APK:** Set `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` in an isolated staging EAS profile.
