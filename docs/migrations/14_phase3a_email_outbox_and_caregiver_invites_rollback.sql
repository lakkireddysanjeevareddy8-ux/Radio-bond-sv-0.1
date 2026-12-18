-- ============================================================================
-- WSG-01 PHASE 3A ROLLBACK SCRIPT
-- Safely reverts Migration 14 email outbox, webhook dedupe, rate limit tables,
-- and Phase 3A RPCs while preserving Migration 12 & 13 security baselines.
-- ============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.get_owner_device_invitations(TEXT);
DROP FUNCTION IF EXISTS public.apply_resend_webhook_event(TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.claim_email_outbox_jobs(TEXT, INTEGER);

DROP TABLE IF EXISTS public.email_rate_limits;
DROP TABLE IF EXISTS public.email_webhook_events;
DROP TABLE IF EXISTS public.email_outbox;

ALTER TABLE public.device_caregiver_invitations
    DROP COLUMN IF EXISTS revoked_by,
    DROP COLUMN IF EXISTS revoked_at,
    DROP COLUMN IF EXISTS accepted_user_id,
    DROP COLUMN IF EXISTS resend_count,
    DROP COLUMN IF EXISTS cooldown_until,
    DROP COLUMN IF EXISTS last_sent_at,
    DROP COLUMN IF EXISTS relationship,
    DROP COLUMN IF EXISTS display_name;

COMMIT;
