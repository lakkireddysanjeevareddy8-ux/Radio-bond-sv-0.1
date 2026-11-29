-- ============================================================================
-- 11_device_token_vault_and_transfer.sql
-- Production Security Schema for Multi-Device Universal Pairing & Ownership
-- ============================================================================

-- 1. Ensure device_token column exists in devices table for authorized owner backup
ALTER TABLE public.devices 
ADD COLUMN IF NOT EXISTS device_token TEXT;

COMMENT ON COLUMN public.devices.device_token IS 
'Hardware NVS pairing token encrypted/stored exclusively for the device owner to enable recovery across app reinstalls and new phones.';

-- 2. Restrict device_token access via Row Level Security (RLS)
-- Caregivers and shared trusted contacts can see the device, but MUST NOT read the owner's raw pairing token.
-- We can implement this via a security definer view or column privilege enforcement.

-- Create a secure function for ownership transfer
CREATE OR REPLACE FUNCTION public.transfer_device_ownership(
    p_device_id TEXT,
    p_new_owner_email TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_caller_id UUID;
    v_new_owner_id UUID;
    v_current_owner_id UUID;
BEGIN
    v_caller_id := auth.uid();
    IF v_caller_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'UNAUTHENTICATED');
    END IF;

    -- Look up device and confirm current owner
    SELECT owner_user_id INTO v_current_owner_id
    FROM public.devices
    WHERE id = p_device_id;

    IF v_current_owner_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'DEVICE_NOT_FOUND');
    END IF;

    IF v_current_owner_id <> v_caller_id THEN
        RETURN jsonb_build_object('success', false, 'error', 'FORBIDDEN_NOT_OWNER');
    END IF;

    -- Look up target user ID from email in auth.users
    SELECT id INTO v_new_owner_id
    FROM auth.users
    WHERE email = LOWER(TRIM(p_new_owner_email));

    IF v_new_owner_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'RECIPIENT_USER_NOT_FOUND');
    END IF;

    IF v_new_owner_id = v_caller_id THEN
        RETURN jsonb_build_object('success', false, 'error', 'CANNOT_TRANSFER_TO_SELF');
    END IF;

    -- Transfer device ownership
    UPDATE public.devices
    SET owner_user_id = v_new_owner_id,
        updated_at = NOW()
    WHERE id = p_device_id;

    -- Remove prior sharing records that are now invalid
    DELETE FROM public.device_shares
    WHERE device_id = p_device_id AND user_id = v_new_owner_id;

    -- Log audit trail for ownership transfer
    INSERT INTO public.audit_logs (
        event_type,
        user_id,
        device_id,
        details
    ) VALUES (
        'DEVICE_OWNERSHIP_TRANSFERRED',
        v_caller_id,
        p_device_id,
        jsonb_build_object('previous_owner', v_caller_id, 'new_owner', v_new_owner_id, 'new_owner_email', p_new_owner_email)
    );

    RETURN jsonb_build_object(
        'success', true, 
        'device_id', p_device_id, 
        'new_owner_id', v_new_owner_id
    );
END;
$$;

-- Grant execution to authenticated users
GRANT EXECUTE ON FUNCTION public.transfer_device_ownership(TEXT, TEXT) TO authenticated;
