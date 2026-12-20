-- ============================================================================
-- Migration 19 Rollback: Remove Phase 6C Escalation Scheduler & Readiness RPC
-- ============================================================================

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        PERFORM cron.unschedule('wsg-process-emergency-escalation');
    END IF;
EXCEPTION WHEN OTHERS THEN
    NULL;
END $$;

DROP FUNCTION IF EXISTS public.get_staging_scheduler_status();
