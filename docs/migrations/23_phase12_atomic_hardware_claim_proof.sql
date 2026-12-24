-- ============================================================================
-- 23_phase12_atomic_hardware_claim_proof.sql
-- Phase 12: Manufacturing Registry Credential Columns, Direct Registration
-- Bypass Prevention & Atomic Hardware Device Ownership + Secret Registration
-- ============================================================================

-- 1. Add missing server-verified hardware credential columns to manufacturing_device_registry
ALTER TABLE public.manufacturing_device_registry
    ADD COLUMN IF NOT EXISTS device_id TEXT,
    ADD COLUMN IF NOT EXISTS provisioned_token_sha256 TEXT,
    ADD COLUMN IF NOT EXISTS hardware_claim_enabled BOOLEAN NOT NULL DEFAULT true;

CREATE UNIQUE INDEX IF NOT EXISTS idx_manufacturing_device_registry_device_id
    ON public.manufacturing_device_registry (device_id)
    WHERE device_id IS NOT NULL;

-- 2. Block direct client ownership-registration bypasses
DROP POLICY IF EXISTS "Owners can insert their own devices" ON public.devices;
DROP POLICY IF EXISTS "Users can insert devices they own" ON public.devices;
REVOKE INSERT ON public.devices FROM anon, authenticated;

REVOKE ALL ON FUNCTION public.upsert_device_secret(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_device_secret(TEXT, TEXT, TEXT) TO service_role;

-- 3. Atomic, server-verified hardware claim + ownership + secret registration RPC
CREATE OR REPLACE FUNCTION public.register_paired_device_atomic(
    p_device_id TEXT,
    p_raw_token TEXT,
    p_claim_proof TEXT,
    p_name TEXT DEFAULT 'Washroom Safety Guardian',
    p_room TEXT DEFAULT 'Washroom',
    p_firmware_version TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_clean_id TEXT := trim(COALESCE(p_device_id, ''));
    v_clean_token TEXT := trim(COALESCE(p_raw_token, ''));
    v_clean_proof TEXT := trim(COALESCE(p_claim_proof, ''));
    v_clean_name TEXT := COALESCE(NULLIF(trim(COALESCE(p_name, '')), ''), 'Washroom Safety Guardian');
    v_clean_room TEXT := COALESCE(NULLIF(trim(COALESCE(p_room, '')), ''), 'Washroom');
    v_owner_id UUID;
    v_hash TEXT;
    v_mfg_record RECORD;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Authentication required';
    END IF;

    IF v_clean_id = '' OR v_clean_id !~ '^[A-Za-z0-9_.:-]{4,64}$' THEN
        RAISE EXCEPTION 'INVALID_INPUT: Invalid device identifier format';
    END IF;

    -- Reject raw BLE MAC addresses as canonical cloud device IDs
    IF v_clean_id ~ '^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$' THEN
        RAISE EXCEPTION 'INVALID_INPUT: Canonical logical device_id required instead of raw BLE MAC';
    END IF;

    -- Require >= 32 char hardware pairing token and reject fabricated/weak tokens
    IF length(v_clean_token) < 32 OR length(v_clean_token) > 256 THEN
        RAISE EXCEPTION 'INVALID_TOKEN: Hardware pairing token must be at least 32 characters';
    END IF;

    IF v_clean_token ~* '^(0123456789abcdef|abcdef0123456789|test|fake|dummy)'
       OR v_clean_token ~ '^(.)\1+$' THEN
        RAISE EXCEPTION 'FABRICATED_TOKEN_REJECTED: Fabricated or low-entropy pairing token rejected';
    END IF;

    -- Require structured BLE possession proof: ble:<peripheral_id>:<token_prefix>
    IF v_clean_proof !~ '^ble:[A-Za-z0-9_.:-]{4,64}:[A-Za-z0-9_-]{6,16}$' THEN
        RAISE EXCEPTION 'CLAIM_PROOF_REQUIRED: Valid BLE hardware possession proof is required';
    END IF;

    v_hash := encode(sha256(convert_to(v_clean_token, 'UTF8')), 'hex');

    -- Require server-verified manufacturing registry entry and matching provisioned token hash
    SELECT id, provisioned_token_sha256, claimed_device_id, activated_at, hardware_claim_enabled
    INTO v_mfg_record
    FROM public.manufacturing_device_registry
    WHERE device_id = v_clean_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'UNREGISTERED_HARDWARE: Device is not registered in the manufacturing registry';
    END IF;

    IF v_mfg_record.hardware_claim_enabled IS NOT TRUE THEN
        RAISE EXCEPTION 'HARDWARE_CLAIM_DISABLED: Hardware claim is disabled for this device';
    END IF;

    IF v_mfg_record.provisioned_token_sha256 IS NULL OR length(trim(v_mfg_record.provisioned_token_sha256)) <> 64 THEN
        RAISE EXCEPTION 'HARDWARE_CREDENTIAL_MISSING: Device lacks server-verified hardware credentials';
    END IF;

    IF lower(trim(v_mfg_record.provisioned_token_sha256)) IS DISTINCT FROM lower(v_hash) THEN
        RAISE EXCEPTION 'CLAIM_PROOF_MISMATCH: Hardware token does not match manufacturing registry';
    END IF;

    IF v_mfg_record.claimed_device_id IS NOT NULL AND v_mfg_record.claimed_device_id <> v_clean_id THEN
        RAISE EXCEPTION 'CONFLICT: Manufacturing registry entry is already bound to another device_id';
    END IF;

    -- Permit controlled ownership initialization/mutation inside this verified RPC
    PERFORM set_config('wsg.allow_ownership_mutation', 'on', true);

    -- Lock target device row atomically
    SELECT owner_user_id INTO v_owner_id
    FROM public.devices
    WHERE id = v_clean_id
    FOR UPDATE;

    IF NOT FOUND THEN
        INSERT INTO public.devices (
            id,
            owner_user_id,
            name,
            device_name,
            room,
            firmware_version,
            last_seen,
            updated_at
        )
        VALUES (
            v_clean_id,
            v_uid,
            v_clean_name,
            v_clean_name,
            v_clean_room,
            NULLIF(trim(COALESCE(p_firmware_version, '')), ''),
            now(),
            now()
        );
    ELSIF v_owner_id IS NULL THEN
        UPDATE public.devices
        SET owner_user_id = v_uid,
            name = v_clean_name,
            device_name = v_clean_name,
            room = v_clean_room,
            firmware_version = COALESCE(NULLIF(trim(COALESCE(p_firmware_version, '')), ''), firmware_version),
            last_seen = now(),
            updated_at = now()
        WHERE id = v_clean_id AND owner_user_id IS NULL;
    ELSIF v_owner_id IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'FORBIDDEN: Device is already owned by another account';
    ELSE
        UPDATE public.devices
        SET name = v_clean_name,
            device_name = v_clean_name,
            room = v_clean_room,
            firmware_version = COALESCE(NULLIF(trim(COALESCE(p_firmware_version, '')), ''), firmware_version),
            last_seen = now(),
            updated_at = now()
        WHERE id = v_clean_id AND owner_user_id = v_uid;
    END IF;

    INSERT INTO public.device_secrets (
        device_id,
        owner_user_id,
        token_sha256,
        device_token,
        token_version,
        last_rotated_at,
        updated_at
    )
    VALUES (
        v_clean_id,
        v_uid,
        v_hash,
        v_clean_token,
        1,
        now(),
        now()
    )
    ON CONFLICT (device_id) DO UPDATE SET
        owner_user_id = EXCLUDED.owner_user_id,
        token_sha256 = EXCLUDED.token_sha256,
        device_token = EXCLUDED.device_token,
        token_version = public.device_secrets.token_version + 1,
        last_rotated_at = now(),
        updated_at = now();

    UPDATE public.manufacturing_device_registry
    SET claimed_device_id = v_clean_id,
        activated_at = COALESCE(activated_at, now())
    WHERE id = v_mfg_record.id;

    RETURN jsonb_build_object(
        'success', true,
        'device_id', v_clean_id,
        'owner_user_id', v_uid
    );
END;
$$;

REVOKE ALL ON FUNCTION public.register_paired_device_atomic(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_paired_device_atomic(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated, service_role;
