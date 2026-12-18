-- ============================================================================
-- WSG-01 PHASE 2A ROLLBACK SCRIPT
-- Safely reverts migration 12 without dropping historical emergency or device rows.
-- Use ONLY if an approved coordinated rollback to pre-Phase-2A schema is required.
-- ============================================================================

BEGIN;

-- 1. Restore device_token column on public.devices from public.device_secrets
ALTER TABLE public.devices
    ADD COLUMN IF NOT EXISTS device_token TEXT;

UPDATE public.devices d
SET device_token = ds.device_token
FROM public.device_secrets ds
WHERE ds.device_id = d.id
  AND ds.device_token IS NOT NULL;

-- 2. Restore original permissive policies from migrations 09 and 10 (only if rolling back)
DROP POLICY IF EXISTS "Verified owners and caregivers can view owned or shared devices" ON public.devices;
CREATE POLICY "Authenticated users can view owned or shared devices"
    ON public.devices FOR SELECT TO authenticated
    USING (
        owner_user_id = auth.uid()
        OR owner_user_id IS NULL
        OR public.is_device_caregiver(id)
    );

DROP POLICY IF EXISTS "Owners have full control over their own emergency_events" ON public.emergency_events;
CREATE POLICY "Owners have full control over their emergency_events"
    ON public.emergency_events FOR ALL TO authenticated
    USING (owner_user_id = auth.uid() OR owner_user_id IS NULL)
    WITH CHECK (owner_user_id = auth.uid() OR owner_user_id IS NULL);

-- 3. Drop Phase 2A RPCs and helper tables (preserve audit_logs and emergency_events history)
DROP FUNCTION IF EXISTS public.upsert_device_secret(TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.get_owner_device_secrets();
DROP FUNCTION IF EXISTS public.get_owner_device_secret(TEXT);
DROP TABLE IF EXISTS public.ingress_replay_cache;
DROP TABLE IF EXISTS public.ingress_rate_limits;
DROP TABLE IF EXISTS public.device_secrets_quarantine;
DROP TABLE IF EXISTS public.device_secrets;

-- Note: New additive columns on emergency_events and emergencies (external_event_id,
-- trigger, is_test, hardware_timestamp_raw, hardware_uptime_sec, server_received_at)
-- are nullable/defaulted and backward-compatible, so preserving them retains data integrity.

COMMIT;
