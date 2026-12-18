# WSG-01 Phase 2A Rollback Plan

**SQL Rollback Script:** `docs/migrations/12_phase2a_security_and_ingress_rollback.sql`  
**Branch Isolation:** All Phase 2A edits live exclusively on Git branch `phase-2a-backend-security` (base `65dfa90`). `main` remains untouched.

---

## 1. Emergency Data Preservation Guarantee

- Running `12_phase2a_security_and_ingress_rollback.sql` runs inside a single PostgreSQL `BEGIN ... COMMIT` transaction.
- **No historical rows are deleted:** `public.emergency_events`, `public.emergencies`, `public.emergency_notifications`, `public.devices`, and `public.audit_logs` retain all incident and audit records.
- Additive nullable/defaulted columns added by Migration 12 (`external_event_id`, `trigger`, `is_test`, `hardware_timestamp_raw`, `hardware_uptime_sec`, `server_received_at`, `acknowledged_by`, `resolved_by`) remain safely intact during rollback so historical ingress events remain readable.

---

## 2. Database Rollback Steps (If Staging Verification Fails)

1. Re-add `public.devices.device_token` and repopulate all owned tokens from `public.device_secrets`:
   - `12_phase2a_security_and_ingress_rollback.sql` executes `ALTER TABLE public.devices ADD COLUMN IF NOT EXISTS device_token TEXT;` followed by `UPDATE public.devices d SET device_token = ds.device_token FROM public.device_secrets ds WHERE ds.device_id = d.id AND ds.device_token IS NOT NULL;`.
2. Re-enable pre-Phase-2A compatibility RLS policies ONLY if reverting Edge Functions simultaneously (never leave legacy permissive policies active alongside exposed production endpoints without compensating network controls).
3. Drop Phase 2A RPCs (`upsert_device_secret`, `get_owner_device_secrets`, `get_owner_device_secret`) and vault/rate tables (`device_secrets`, `device_secrets_quarantine`, `ingress_rate_limits`, `ingress_replay_cache`).

---

## 3. Application & Edge Function Rollback

- **Git Code Rollback:** `git checkout main` (or revert branch `phase-2a-backend-security`) immediately restores every Edge Function and mobile service file to baseline commit `65dfa90`.
- **Supabase Edge Functions:** Re-deploy prior tag `65dfa90` versions of `device-emergency-ingress`, `emergency-push-dispatch`, and `escalate-emergency` alongside the SQL rollback so client and server schemas stay synchronized.
- **Verification After Rollback:** Run `node --stack-size=8192 ./node_modules/typescript/bin/tsc --noEmit` and confirm staging health check / BLE pairing smoke test succeeds.
