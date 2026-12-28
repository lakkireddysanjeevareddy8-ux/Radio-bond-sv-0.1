-- ============================================================================
-- 24_caregiver_network_phase1_rollback.sql
-- ============================================================================

DROP FUNCTION IF EXISTS public.leave_caregiver_relationship_atomic(TEXT);
DROP FUNCTION IF EXISTS public.decline_caregiver_invitation_atomic(UUID);
DROP FUNCTION IF EXISTS public.get_my_received_invitations();

DROP TRIGGER IF EXISTS trg_audit_device_caregivers ON public.device_caregivers;
DROP TRIGGER IF EXISTS trg_audit_dc_invitations ON public.device_caregiver_invitations;
DROP FUNCTION IF EXISTS public.audit_caregiver_lifecycle_changes();

DROP TABLE IF EXISTS public.caregiver_audit_events;

UPDATE public.device_caregiver_invitations
SET status = 'revoked',
    revoked_at = COALESCE(revoked_at, declined_at, now()),
    revoked_by = COALESCE(revoked_by, declined_by)
WHERE status = 'declined';

ALTER TABLE public.device_caregiver_invitations
    DROP CONSTRAINT IF EXISTS device_caregiver_invitations_status_check;

ALTER TABLE public.device_caregiver_invitations
    ADD CONSTRAINT device_caregiver_invitations_status_check
    CHECK (status IN ('pending', 'accepted', 'revoked', 'expired'));

ALTER TABLE public.device_caregiver_invitations
    DROP COLUMN IF EXISTS declined_by,
    DROP COLUMN IF EXISTS declined_at;
