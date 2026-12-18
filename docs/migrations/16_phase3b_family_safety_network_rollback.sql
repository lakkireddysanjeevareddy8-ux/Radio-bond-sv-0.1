-- ============================================================================
-- WSG-01 PHASE 3B ROLLBACK SCRIPT
-- Drops Phase 3B RPCs and emergency_acknowledgements while preserving devices
-- and historical emergency_events cleanly.
-- ============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.get_my_shared_devices();
DROP FUNCTION IF EXISTS public.deactivate_user_push_token(TEXT);
DROP FUNCTION IF EXISTS public.acknowledge_emergency_synchronized(UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.get_device_family_overview(TEXT);

DROP TABLE IF EXISTS public.emergency_acknowledgements;

ALTER TABLE public.emergency_events
    DROP COLUMN IF EXISTS responding_at,
    DROP COLUMN IF EXISTS responding_actor_name,
    DROP COLUMN IF EXISTS responding_user_id;

ALTER TABLE public.device_caregivers
    DROP CONSTRAINT IF EXISTS device_caregivers_not_self_check;

COMMIT;
