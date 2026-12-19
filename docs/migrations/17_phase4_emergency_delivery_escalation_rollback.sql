-- ============================================================================
-- WSG-01 PHASE 4 ROLLBACK SCRIPT
-- Drops Phase 4 lifecycle, durable escalation, and delivery-attempt tables/RPCs
-- cleanly while preserving historical emergency_events rows.
-- ============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.get_emergency_monitoring_details(UUID);
DROP FUNCTION IF EXISTS public.claim_due_emergency_escalations(TEXT, INTEGER, INTEGER, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.reconcile_emergency_outbox_attempt(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.claim_emergency_outbox_jobs(TEXT, INTEGER, INTEGER, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.transition_emergency_lifecycle(UUID, TEXT, UUID, TEXT, TEXT, JSONB);

DROP TABLE IF EXISTS public.emergency_escalations;
DROP TABLE IF EXISTS public.emergency_delivery_attempts;
DROP TABLE IF EXISTS public.emergency_lifecycle_audit;

ALTER TABLE public.emergency_notifications
    DROP CONSTRAINT IF EXISTS emergency_notifications_type_v4_check,
    DROP CONSTRAINT IF EXISTS emergency_notifications_status_v4_check;

ALTER TABLE public.emergency_notification_outbox
    DROP CONSTRAINT IF EXISTS emergency_notification_outbox_failure_class_check,
    DROP CONSTRAINT IF EXISTS emergency_notification_outbox_status_v4_check,
    DROP CONSTRAINT IF EXISTS emergency_notification_outbox_channel_check,
    DROP COLUMN IF EXISTS expires_at,
    DROP COLUMN IF EXISTS dead_letter_at,
    DROP COLUMN IF EXISTS receipt_checked_at,
    DROP COLUMN IF EXISTS provider_receipt_status,
    DROP COLUMN IF EXISTS provider_ticket_id,
    DROP COLUMN IF EXISTS failure_classification,
    DROP COLUMN IF EXISTS max_attempts,
    DROP COLUMN IF EXISTS lease_expires_at,
    DROP COLUMN IF EXISTS lease_owner,
    DROP COLUMN IF EXISTS escalation_step,
    DROP COLUMN IF EXISTS channel;

ALTER TABLE public.emergency_events
    DROP CONSTRAINT IF EXISTS emergency_events_status_v4_check,
    DROP CONSTRAINT IF EXISTS emergency_events_lifecycle_state_check,
    DROP COLUMN IF EXISTS lifecycle_state;

COMMIT;
