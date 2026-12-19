-- ============================================================================
-- WSG-01 PHASE 5 ROLLBACK SCRIPT
-- Drops Phase 5 connectivity snapshot RPC and private lifecycle authorization schema
-- cleanly while keeping prior device & emergency records intact.
-- ============================================================================

BEGIN;

DROP FUNCTION IF EXISTS public.get_device_connectivity_snapshot(TEXT);
DROP TABLE IF EXISTS wsg_internal.authorized_lifecycle_updates;
DROP SCHEMA IF EXISTS wsg_internal CASCADE;

COMMIT;
