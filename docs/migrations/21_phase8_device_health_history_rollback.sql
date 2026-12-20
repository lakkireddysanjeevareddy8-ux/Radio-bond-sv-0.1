-- ============================================================================
-- Migration 21 Rollback: Remove Phase 8 Device Health History & RPCs
-- ============================================================================

DROP FUNCTION IF EXISTS public.get_device_health_history(TEXT, INTEGER);
DROP FUNCTION IF EXISTS public.record_device_health_history(
    TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ
);
DROP TABLE IF EXISTS public.device_health_history;
