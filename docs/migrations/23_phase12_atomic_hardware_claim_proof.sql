-- ============================================================================
-- 23_phase12_atomic_hardware_claim_proof.sql
-- Phase 12: Atomic Hardware Device Ownership + Secret Registration with
-- Server-Side Claim Proof & Fabricated Token Rejection
-- ============================================================================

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
    v_mfg_hash TEXT;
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

    -- If a manufacturing registry entry exists with a provisioned token hash, enforce match
    SELECT provisioned_token_sha256 INTO v_mfg_hash
    FROM public.manufacturing_device_registry
    WHERE device_id = v_clean_id
    LIMIT 1;

    IF v_mfg_hash IS NOT NULL AND v_mfg_hash <> '' AND v_mfg_hash IS DISTINCT FROM v_hash THEN
        RAISE EXCEPTION 'CLAIM_PROOF_MISMATCH: Hardware token does not match manufacturing registry';
    END IF;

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

    RETURN jsonb_build_object(
        'success', true,
        'device_id', v_clean_id,
        'owner_user_id', v_uid
    );
END;
$$;

REVOKE ALL ON FUNCTION public.register_paired_device_atomic(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_paired_device_atomic(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated, service_role;
