-- ============================================================================
-- 23_phase12_atomic_hardware_claim_proof_rollback.sql
-- ============================================================================

DROP FUNCTION IF EXISTS public.register_paired_device_atomic(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT);

GRANT EXECUTE ON FUNCTION public.upsert_device_secret(TEXT, TEXT, TEXT) TO authenticated;
GRANT INSERT ON public.devices TO authenticated;

DROP POLICY IF EXISTS "Owners can insert their own devices" ON public.devices;
CREATE POLICY "Owners can insert their own devices"
    ON public.devices FOR INSERT TO authenticated
    WITH CHECK (owner_user_id = auth.uid());

DROP INDEX IF EXISTS public.idx_manufacturing_device_registry_device_id;

ALTER TABLE public.manufacturing_device_registry
    DROP COLUMN IF EXISTS hardware_claim_enabled,
    DROP COLUMN IF EXISTS provisioned_token_sha256,
    DROP COLUMN IF EXISTS device_id;
