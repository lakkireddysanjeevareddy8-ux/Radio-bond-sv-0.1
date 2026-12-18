# WSG-01 Phase 2A Database Migration Plan

**Migration File:** `docs/migrations/12_phase2a_security_and_ingress.sql`  
**Rollback File:** `docs/migrations/12_phase2a_security_and_ingress_rollback.sql`  
**Historical Migrations Policy:** Migrations `01` through `11` remain completely untouched (`01_trusted_contacts.sql` through `11_device_token_vault_and_transfer.sql`).

---

## 1. Schema & Security Changes Applied by Migration 12

1. **Audit Logging (`public.audit_logs`)**
   - Stores security-sensitive events (`DEVICE_SECRET_UPSERTED`, `OWNERSHIP_TRANSFERRED`).
   - RLS restricts `SELECT` to `actor_user_id = auth.uid()` and grants `ALL` only to `service_role`.
2. **Ingress Protection Backing Tables**
   - `public.ingress_rate_limits` and `public.ingress_replay_cache` created with RLS enabled and `REVOKE ALL` from `anon, authenticated` (strictly `service_role`).
3. **Server-Isolated Credential Vault (`public.device_secrets`)**
   - Columns: `device_id (PK -> devices.id)`, `owner_user_id (NOT NULL -> auth.users.id)`, `token_sha256 (NOT NULL)`, `device_token`, `token_version`, `last_rotated_at`, `created_at`, `updated_at`.
   - `public.device_secrets_quarantine` archives SHA-256 hashes of any orphaned unclaimed (`owner_user_id IS NULL`) tokens found during migration without exposing plaintext.
   - `REVOKE ALL` from `anon, authenticated` blocks direct PostgREST `from('device_secrets')` queries completely.
   - **Credential Transition:** Copies all owned non-empty `devices.device_token` rows into `public.device_secrets`, computes built-in Postgres `sha256(...)`, and then drops `public.devices.device_token` so `SELECT * FROM devices` can never expose secrets.
4. **Owner-Only Credential RPCs (`SECURITY DEFINER`, `SET search_path = public`)**
   - `upsert_device_secret(p_device_id, p_raw_token, p_claim_proof)`: Enforces authentication, token length (`16..256`), claim proof on new/unclaimed devices (`p_claim_proof` >= 4 chars), and rejects existing devices owned by another user (`FORBIDDEN`).
   - `get_owner_device_secrets()` and `get_owner_device_secret(p_device_id)`: Verify `devices.owner_user_id = auth.uid()` AND `device_secrets.owner_user_id = auth.uid()`. Caregivers, non-owners, and `anon` are denied.
5. **Fixed Ownership Transfer (`transfer_device_ownership`)**
   - Replaces Migration 11's broken function (removing nonexistent `device_shares` query), verifies caller owns device, moves `devices.owner_user_id` AND `device_secrets.owner_user_id` atomically to the new owner (immediately cutting off prior owner access), deletes prior owner's `trusted_contacts` grants for that device, and records an `OWNERSHIP_TRANSFERRED` audit log.
6. **Emergency Schema Alignment & DB Idempotency**
   - Adds to `public.emergency_events`: `external_event_id`, `trigger`, `is_test`, `hardware_timestamp_raw`, `hardware_uptime_sec`, `server_received_at`, `acknowledged_by`, `resolved_by`, `updated_at`.
   - Adds partial unique index `idx_emergency_events_device_external_id ON public.emergency_events(device_id, external_event_id) WHERE device_id IS NOT NULL AND external_event_id IS NOT NULL`.
   - Adds non-breaking traceability columns to `public.emergencies` (`external_event_id`, `emergency_event_uuid`, `owner_user_id`, `acknowledged_by`, `resolved_by`, `hardware_uptime_sec`) + partial unique index `idx_emergencies_device_external_id`.
7. **Strict Multi-Tenant RLS & Revocation Hardening**
   - Drops all legacy permissive `WITH CHECK (true)` / `USING (true)` / `owner_user_id IS NULL` policies across `devices`, `emergencies`, `emergency_events`, `telemetry`, `device_health`, and `visit_log`.
   - Revokes `anon` table privileges across operational tables (`devices`, `emergencies`, `telemetry`, `device_health`, `device_quiet_hours`, `device_push_tokens`, `trusted_contacts`, `emergency_contacts`, `emergency_events`, `emergency_notifications`, `notification_devices`, `visit_log`).
   - Updates `is_device_caregiver(p_device_id)` and `emergency_events` policies to enforce `ec.is_enabled = true AND tcu.status = 'active'`, block caregiver access to `is_test`/`source = 'test'` records, restrict caregiver updates strictly to `status = 'acknowledged'`, and restrict `device_push_tokens` writes to owned/caregiver-accessible devices for `auth.uid()` only.

---

## 2. Phased Coordinated Deployment Order (Zero-Downtime Strategy)

> **Constraint:** Do not apply to production without explicit release approval.

1. **Step 1 (Pre-Deploy Snapshot):** Take a PostgreSQL logical dump/snapshot of `public.devices`, `public.emergencies`, and `public.emergency_events`. Verify row counts of owned devices vs unowned devices (`SELECT owner_user_id IS NULL, COUNT(*) FROM public.devices GROUP BY 1`).
2. **Step 2 (Apply Migration 12 on Staging First):** Run `docs/migrations/12_phase2a_security_and_ingress.sql` inside a single transaction or staging branch database and confirm:
   - `device_secrets` row count equals claimed devices with prior non-empty `device_token`.
   - `devices.device_token` column is dropped.
3. **Step 3 (Deploy Edge Functions Simultaneously):** Deploy updated `device-emergency-ingress`, `emergency-push-dispatch`, and `escalate-emergency` via `supabase functions deploy`, verifying `WEBHOOK_SECRET`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY` secrets are set.
4. **Step 4 (Release Compatible Mobile App Build):** Ship mobile client containing RPC-based `SecureTokenStorage` so re-installs and new device claims call `upsert_device_secret` / `get_owner_device_secret`. (Note: Existing devices already storing their 32-byte token locally in `expo-secure-store` continue authenticating BLE commands locally without interruption.)
5. **Step 5 (Verification Queries):** Confirm `anon` and caregiver accounts receive `42501` / zero rows on `device_secrets` and unclaimed `devices`, while owners can view devices and dispatch emergencies cleanly.
