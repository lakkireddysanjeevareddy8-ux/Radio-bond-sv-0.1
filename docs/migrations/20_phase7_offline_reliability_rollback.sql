-- ============================================================================
-- Migration 20 Rollback: Remove Phase 7 Offline Sync RPC
-- ============================================================================

DROP FUNCTION IF EXISTS public.sync_offline_emergency_event(
    TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TIMESTAMPTZ, BIGINT, DOUBLE PRECISION, DOUBLE PRECISION, BOOLEAN, JSONB, TEXT, TEXT
);
